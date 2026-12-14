package core

// !!! This import needs to be the first import, please do not change this !!!
import _ "github.com/snyk/go-application-framework/pkg/networking/fips_enable"
import (
	"github.com/snyk/cli/cliv2/internal/helpdocs"
	"github.com/snyk/cli/cliv2/internal/helprouting"
)

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/rs/zerolog"
	"github.com/snyk/cli-extension-dep-graph/v2/pkg/ecosystems/orchestrator"
	"github.com/snyk/error-catalog-golang-public/cli"
	"github.com/spf13/cobra"
	"github.com/spf13/pflag"

	"github.com/snyk/go-application-framework/pkg/ui/consoleui"

	"github.com/snyk/go-application-framework/pkg/analytics"
	"github.com/snyk/go-application-framework/pkg/app"
	"github.com/snyk/go-application-framework/pkg/configuration"
	"github.com/snyk/go-application-framework/pkg/configuration/profile"
	"github.com/snyk/go-application-framework/pkg/instrumentation"
	"github.com/snyk/go-application-framework/pkg/logging"

	"github.com/snyk/cli/cliv2/cmd/cliv2/behavior/legacy"
	"github.com/snyk/cli/cliv2/internal/cliv2"
	"github.com/snyk/cli/cliv2/internal/constants"

	persona "github.com/snyk/cli/cliv2/internal/persona"
	"github.com/snyk/cli/cliv2/internal/persona/agent"
	cliv2utils "github.com/snyk/cli/cliv2/internal/utils"

	localworkflows "github.com/snyk/go-application-framework/pkg/local_workflows"
	"github.com/snyk/go-application-framework/pkg/local_workflows/config_utils"
	"github.com/snyk/go-application-framework/pkg/local_workflows/network_utils"

	"github.com/snyk/go-application-framework/pkg/local_workflows/output_workflow"
	"github.com/snyk/go-application-framework/pkg/networking"
	"github.com/snyk/go-application-framework/pkg/networking/middleware"
	"github.com/snyk/go-application-framework/pkg/runtimeinfo"
	"github.com/snyk/go-application-framework/pkg/ui"
	"github.com/snyk/go-application-framework/pkg/ui/uitypes"
	"github.com/snyk/go-application-framework/pkg/utils"
	"github.com/snyk/go-application-framework/pkg/workflow"

	cli_errors "github.com/snyk/cli/cliv2/internal/errors"
	"github.com/snyk/cli/cliv2/pkg/basic_workflows"
)

// Option configures the CLI runner.
type Option func(*runnerConfig)

type runnerConfig struct {
	additionalExtensions []workflow.ExtensionInit
}

// WithAdditionalExtensions adds extension initializers to the CLI beyond the
// core set.  This is the hook used by the enterprise/private entry point.
func WithAdditionalExtensions(exts ...workflow.ExtensionInit) Option {
	return func(c *runnerConfig) {
		c.additionalExtensions = append(c.additionalExtensions, exts...)
	}
}

// Run is the public entry point for the CLI. It accepts options to customise
// behaviour — most notably WithAdditionalExtensions for injecting private
// extension initializers.
func Run(opts ...Option) int {
	cfg := &runnerConfig{}
	for _, opt := range opts {
		opt(cfg)
	}
	return mainWithErrorCode(cfg.additionalExtensions)
}

// internalOS is build-scoped: it is injected at build time (see the Makefile) and never changes at runtime.
var internalOS string

// cliRun is what one run of the CLI works on. It is created once per run and handed to the commands and to the
// teardown, so every function says what it uses. Only what is injected at build time (internalOS) is kept
// outside of it.
type cliRun struct {
	engine workflow.Engine
	// profileName is the configuration profile the run was started with. It is read once at startup, before config is
	// replaced by the configuration of that profile, see selectProfile.
	profileName string
	// configErr is why the configuration of the run cannot be used: SNYK-CLI-0041 when SNYK_CONFIG_FILE names a file
	// that cannot be used, otherwise the validation error of the profile when the run could not select it. The run fails
	// with the error before any command runs, see execute.
	configErr error
	// config is assigned in execute: first the default configuration, then once by selectProfile, which runs before the
	// timeout can fire. The teardown reads it from the goroutine of the timeout, which is started after the selection.
	config       configuration.Configuration
	logger       *zerolog.Logger
	helpProvided bool
	// scrubber is the writer behind logger. It is built from the default configuration, so the secrets of the
	// configuration of the run are added to it, see scrubConfigurationSecrets.
	scrubber logging.ScrubbingLogWriter

	// interactionId identifies this run. It is sent as a URN, see instrumentation.AssembleUrnFromUUID.
	interactionId string
}

const (
	unknownCommandMessage     string = "unknown command"
	disable_analytics_flag    string = "DISABLE_ANALYTICS"
	debug_level_flag          string = "log-level"
	integrationNameFlag       string = "integration-name"
	maxNetworkRequestAttempts string = "max-attempts"
	teardownTimeout                  = 5 * time.Second

	codeUseUfmConfigKey   string = "internal_code_use_ufm"
	ufmPresenterConfigKey string = "internal_use_ufm_presenter"
)

type JsonErrorStruct struct {
	Ok       bool   `json:"ok"`
	ErrorMsg string `json:"error"`
	Path     string `json:"path"`
}

type HandleError int

const (
	handleErrorFallbackToLegacyCLI HandleError = iota
	handleErrorShowHelp            HandleError = iota
	handleErrorUnhandled           HandleError = iota
)

// Initialize the given configuration with CLI specific aspects
func initApplicationConfiguration(config configuration.Configuration) {
	config.AddAlternativeKeys(configuration.AUTHENTICATION_TOKEN, []string{"snyk_cfg_api", "api"})
	config.AddAlternativeKeys(configuration.AUTHENTICATION_BEARER_TOKEN, []string{"snyk_docker_token"})
	config.AddAlternativeKeys(configuration.API_URL, []string{"endpoint"})
	config.AddAlternativeKeys(configuration.ADD_TRUSTED_CA_FILE, []string{"NODE_EXTRA_CA_CERTS"})
	config.AddAlternativeKeys(configuration.ANALYTICS_DISABLED, []string{strings.ToLower(constants.SNYK_ANALYTICS_DISABLED_ENV), "snyk_cfg_disable_analytics", "disable-analytics", "disable_analytics"})
	config.AddAlternativeKeys(configuration.ORGANIZATION, []string{"snyk_cfg_org"})
	config.AddAlternativeKeys(configuration.TENANT, []string{"snyk_cfg_tenant"})
	config.AddAlternativeKeys(configuration.PREVIEW_FEATURES_ENABLED, []string{"snyk_preview"})
	config.AddAlternativeKeys(configuration.LOG_LEVEL, []string{debug_level_flag})
	config.AddAlternativeKeys(configuration.INTEGRATION_NAME, []string{integrationNameFlag})
	config.AddAlternativeKeys(middleware.ConfigurationKeyRequestAttempts, []string{"snyk_max_attempts", maxNetworkRequestAttempts})
	config.AddAlternativeKeys(cliv2.ConfigKeyRequestConcurrency, []string{"snyk_request_concurrency"})
	// the flag wins over the environment variable
	config.AddAlternativeKeys(profile.ConfigKey, []string{profileFlag, profileEnvAlias})
	config.AddAlternativeKeys(profile.DirKey, []string{profileDirEnvAlias})
}

func getFullCommandString(cmd *cobra.Command) string {
	fullCommandPath := []string{cmd.Name()}
	fn := func(c *cobra.Command) {
		if c.HasParent() {
			fullCommandPath = append(fullCommandPath, c.Name())
		}
	}
	cmd.VisitParents(fn)

	for i, j := 0, len(fullCommandPath)-1; i < j; i, j = i+1, j-1 {
		fullCommandPath[i], fullCommandPath[j] = fullCommandPath[j], fullCommandPath[i]
	}

	name := strings.Join(fullCommandPath, " ")
	return name
}

func updateConfigFromParameter(config configuration.Configuration, args []string, rawArgs []string) {
	// extract everything behind --
	doubleDashArgs := []string{}
	doubleDashFound := false
	for _, v := range rawArgs {
		if doubleDashFound {
			doubleDashArgs = append(doubleDashArgs, v)
		} else if v == "--" {
			doubleDashFound = true
		}
	}
	config.Set(configuration.UNKNOWN_ARGS, doubleDashArgs)

	// Only positional args before "--" are input directories. Everything after "--" is
	// passthrough (e.g. build-tool flags like `-s settings.xml`) and must not leak into
	// INPUT_DIRECTORY, otherwise it gets misread as a path/package and force-routes to legacy.
	// cobra appends the post-"--" tokens as the suffix of args, so trim them off.
	positionalArgs := args
	if len(doubleDashArgs) > 0 && len(args) >= len(doubleDashArgs) {
		positionalArgs = args[:len(args)-len(doubleDashArgs)]
	}

	if len(positionalArgs) > 0 {
		config.Set(configuration.INPUT_DIRECTORY, positionalArgs)
		config.Set(localworkflows.ConfigurationNewAuthenticationToken, positionalArgs[0])
	}
}

// main workflow
func (r *cliRun) runCommand(cmd *cobra.Command, args []string) error {
	// since cobra doesn't tell us if -- was found, os.Args is required in addition
	return r.runMainWorkflow(cmd, args, os.Args)
}

func (r *cliRun) runMainWorkflow(cmd *cobra.Command, args []string, rawArgs []string) error {
	err := r.config.AddFlagSet(cmd.Flags())
	if err != nil {
		r.logger.Print("Failed to add flags", err)
		return err
	}

	// init UI
	errorUI := consoleui.WithErrorOutput(os.Stdout)
	if output_workflow.DefaultOutputIsStructured(r.config) {
		errorUI = consoleui.WithErrorOutput(os.Stderr)
	}
	mainUI := consoleui.New(consoleui.WithInput(os.Stdin), consoleui.WithOutput(os.Stdout), consoleui.WithProgressWriter(os.Stderr), errorUI)
	r.engine.SetUserInterface(mainUI)

	// global handling of experimental commands
	if config_utils.IsExperimental(cmd.Flags()) {
		if !r.config.GetBool(configuration.FLAG_EXPERIMENTAL) {
			return cli.NewCommandIsExperimentalError(getFullCommandString(cmd))
		}
	}

	updateConfigFromParameter(r.config, args, rawArgs)

	name := getFullCommandString(cmd)
	r.logger.Print("Running ", name)
	r.engine.GetAnalytics().SetCommand(name)

	err = runWorkflowAndProcessData(cmd.Context(), r.engine, r.logger, name)

	return err
}

func runWorkflowAndProcessData(ctx context.Context, engine workflow.Engine, logger *zerolog.Logger, name string) error {
	ic := engine.GetAnalytics().GetInstrumentation()

	output, err := engine.Invoke(workflow.NewWorkflowIdentifier(name), workflow.WithContext(ctx), workflow.WithInstrumentationCollector(ic))
	if err != nil {
		logger.Print("Failed to execute the command! ", err)
		return err
	}

	outputFiltered, err := engine.Invoke(localworkflows.WORKFLOWID_FILTER_FINDINGS, workflow.WithContext(ctx), workflow.WithInput(output), workflow.WithInstrumentationCollector(ic))
	if err != nil {
		logger.Err(err).Msg(err.Error())
		return err
	}

	_, err = engine.Invoke(localworkflows.WORKFLOWID_OUTPUT_WORKFLOW, workflow.WithContext(ctx), workflow.WithInput(outputFiltered), workflow.WithInstrumentationCollector(ic))
	if err == nil {
		err = getErrorFromWorkFlowData(engine, outputFiltered)
	}
	return err
}

func (r *cliRun) defaultCmd(args []string) error {
	return r.invokeLegacyCLI(args)
}

// invokeLegacyCLI runs the legacy CLI with the given args.
func (r *cliRun) invokeLegacyCLI(args []string) error {
	inputDirectory := cliv2.DetermineInputDirectory(basic_workflows.RemoveConfigProfile(args))
	if len(inputDirectory) > 0 {
		r.config.Set(configuration.INPUT_DIRECTORY, inputDirectory)
	}

	// prepare the invocation of the legacy CLI by
	// * enabling stdio
	// * by specifying the raw cmd args for it
	r.config.Set(configuration.WORKFLOW_USE_STDIO, true)
	r.config.Set(configuration.RAW_CMD_ARGS, args)
	_, err := r.engine.Invoke(basic_workflows.WORKFLOWID_LEGACY_CLI)
	return err
}

// runLegacyHelp shows the help of the legacy CLI. Help reads no credentials, so it runs under a profile too.
func (r *cliRun) runLegacyHelp() error {
	filteredArgs := utils.RemoveSimilar(basic_workflows.RemoveConfigProfile(os.Args[1:]), "--")
	return r.invokeLegacyCLI(append(filteredArgs, "--help"))
}

func (r *cliRun) runTestCommandWithSarifEqualJson(cmd *cobra.Command, args []string) error {
	configureSarifEqualJSON(r.config)
	return r.runCommand(cmd, args)
}

func configureSarifEqualJSON(config configuration.Configuration) {
	// ensure legacy behavior, where sarif and json can be used interchangeably
	config.AddAlternativeKeys(output_workflow.OUTPUT_CONFIG_KEY_SARIF, []string{output_workflow.OUTPUT_CONFIG_KEY_JSON})

	// TemplateFiles stay empty so the output workflow picks the templates matching the data model (LFM or UFM)
	fileWriters := []output_workflow.FileWriter{
		{
			NameConfigKey:     output_workflow.OUTPUT_CONFIG_KEY_SARIF_FILE,
			MimeType:          output_workflow.SARIF_MIME_TYPE,
			TemplateFiles:     nil,
			WriteEmptyContent: true,
		},
		{
			NameConfigKey:     output_workflow.OUTPUT_CONFIG_KEY_JSON_FILE,
			MimeType:          output_workflow.SARIF_MIME_TYPE,
			TemplateFiles:     nil,
			WriteEmptyContent: false,
		},
		{
			NameConfigKey:     output_workflow.OUTPUT_CONFIG_KEY_HTML_FILE,
			MimeType:          output_workflow.HTML_MIME_TYPE,
			TemplateFiles:     nil,
			WriteEmptyContent: true,
		},
	}
	config.Set(output_workflow.OUTPUT_CONFIG_KEY_FILE_WRITERS, fileWriters)

	// ensure that json is translated to sarif for the default writer as well
	defaultWriterLookup := map[string]string{
		output_workflow.JSON_MIME_TYPE: output_workflow.SARIF_MIME_TYPE,
	}
	config.Set(output_workflow.OUTPUT_CONFIG_KEY_DEFAULT_WRITER_LUT, defaultWriterLookup)
}

func isHtmlOutput(flags *pflag.FlagSet) bool {
	html, _ := flags.GetBool(output_workflow.OUTPUT_CONFIG_KEY_HTML)
	htmlFile, _ := flags.GetString(output_workflow.OUTPUT_CONFIG_KEY_HTML_FILE)
	return html || htmlFile != ""
}

func (r *cliRun) runOSTestCommand(cmd *cobra.Command, args []string) error {
	if !r.config.IsSet(ufmPresenterConfigKey) {
		r.config.Set(ufmPresenterConfigKey, true)
	}

	if isHtmlOutput(cmd.Flags()) {
		r.config.Set(ufmPresenterConfigKey, true)
		r.config.Set(orchestrator.FlagUnifiedTestAPIOsCLI.Key, true)
	}

	return r.runCommand(cmd, args)
}

func (r *cliRun) runCodeTestCommand(cmd *cobra.Command, args []string) error {
	if isHtmlOutput(cmd.Flags()) {
		r.config.Set(codeUseUfmConfigKey, true)
	}
	return r.runTestCommandWithSarifEqualJson(cmd, args)
}

func (r *cliRun) runSecretsTestCommand(cmd *cobra.Command, args []string) error {
	return r.runTestCommandWithSarifEqualJson(cmd, args)
}

func (r *cliRun) runAuthCommand(cmd *cobra.Command, args []string) error {
	err := r.runCommand(cmd, args)

	reloadError := r.config.ReloadConfig()
	if reloadError != nil {
		r.logger.Err(reloadError).Msg("Failed to reload the configuration after authentication.")
	}

	return err
}

func getGlobalFLags() *pflag.FlagSet {
	globalConfigurationOptions := workflow.GetGlobalConfiguration()
	globalFLags := workflow.FlagsetFromConfigurationOptions(globalConfigurationOptions)
	globalFLags.Bool(basic_workflows.PROXY_NOAUTH, false, "")
	globalFLags.Bool(disable_analytics_flag, false, "")
	globalFLags.String(debug_level_flag, "debug", "")
	globalFLags.String(integrationNameFlag, "", "")
	globalFLags.String(profileFlag, "", "Use the settings of the named configuration profile instead of the default.")
	globalFLags.Int(maxNetworkRequestAttempts, -1, "Maximum total network attempts, including the initial request (minimum: 1)")
	return globalFLags
}

func emptyCommandFunction(_ *cobra.Command, _ []string) error {
	return fmt.Errorf("%s", unknownCommandMessage)
}

func (r *cliRun) createCommandsForWorkflows(rootCommand *cobra.Command) {
	workflowIdList := r.engine.GetWorkflows()
	commandMap := make(map[string]*cobra.Command)
	for i := range workflowIdList {
		currentId := workflowIdList[i]
		currentCommandString := workflow.GetCommandFromWorkflowIdentifier(currentId)

		workflowEntry, _ := r.engine.GetWorkflow(currentId)

		workflowOptions := workflowEntry.GetConfigurationOptions()
		flagset := workflow.FlagsetFromConfigurationOptions(workflowOptions)

		workflowParts := strings.Split(currentCommandString, " ")

		parentCommand := rootCommand
		var currentParts string
		for level := 0; level < len(workflowParts); level++ {
			subCmdName := workflowParts[level]
			currentParts += " " + subCmdName
			subCmd := commandMap[currentParts]
			if subCmd == nil {
				subCmd = &cobra.Command{
					Use:                subCmdName,
					Hidden:             true,
					RunE:               emptyCommandFunction, // ensure to trigger the fallback case
					DisableFlagParsing: true,                 // disable flag parsing to allow arbitrary flags for commands that will trigger the fallback
				}
				parentCommand.AddCommand(subCmd)
				commandMap[currentParts] = subCmd
			}
			parentCommand = subCmd
		}

		// last parentCommand is the last level of the command, e.g. in the snyk iac capture workflow, it would be 'capture'
		// we add flags and command line only to that one
		if flagset != nil {
			parentCommand.Flags().AddFlagSet(flagset)
		}
		parentCommand.RunE = r.runCommand
		parentCommand.Hidden = !workflowEntry.IsVisible()
		parentCommand.DisableFlagParsing = false

		// special case for snyk code test
		switch currentCommandString {
		case "code test":
			// to preserve backwards compatibility we will need to relax flag validation
			parentCommand.FParseErrWhitelist.UnknownFlags = true

			// use the special run command to ensure that the non-standard behavior of the command can be kept
			parentCommand.RunE = r.runCodeTestCommand
		case "secrets test":
			// use the special run command to ensure that the non-standard behavior of the command can be kept
			parentCommand.RunE = r.runSecretsTestCommand
		case "test":
			legacy.SetupTestMonitorCommand(parentCommand)
			parentCommand.RunE = r.runOSTestCommand
		case "monitor":
			legacy.SetupTestMonitorCommand(parentCommand)
		case "auth":
			parentCommand.RunE = r.runAuthCommand
		case "agent-scan":
			// to preserve backwards compatibility we will need to relax flag validation
			parentCommand.FParseErrWhitelist.UnknownFlags = true
			parentCommand.Aliases = []string{"mcp-scan"}
		case "fix":
			// to preserve backwards compatibility we will need to relax flag validation
			parentCommand.FParseErrWhitelist.UnknownFlags = true
		}
	}
}

func (r *cliRun) prepareRootCommand(router *helprouting.Router) *cobra.Command {
	rootCommand := cobra.Command{
		Use: "snyk",
		RunE: func(cmd *cobra.Command, _ []string) error {
			return r.defaultCmd(os.Args[1:])
		},
	}

	// Help precedence: synced user-doc Markdown (legacy CLI) when available; otherwise Cobra help.
	root := &rootCommand
	helpCommand := cobra.Command{
		Use: "help",
		RunE: func(c *cobra.Command, _ []string) error {
			return router.Help(c, root, os.Args[1:])
		},
	}

	// some static/global cobra configuration
	rootCommand.CompletionOptions.DisableDefaultCmd = true
	rootCommand.SilenceErrors = true
	rootCommand.SilenceUsage = true
	rootCommand.FParseErrWhitelist.UnknownFlags = true

	rootCommand.SetHelpFunc(func(c *cobra.Command, _ []string) { _ = router.Help(c, root, os.Args[1:]) })
	rootCommand.SetHelpCommand(&helpCommand)
	rootCommand.PersistentFlags().AddFlagSet(getGlobalFLags())

	return &rootCommand
}

func (r *cliRun) handleError(err error) HandleError {
	resultError := handleErrorUnhandled
	preCondition := err != nil && !r.helpProvided

	// Cases:
	// - error from extension -> ignore
	// - error unknown command -> fallback
	// - error known command but unknown flag -> help

	if preCondition {
		errString := err.Error()
		flagError := strings.Contains(errString, "unknown flag") ||
			strings.Contains(errString, "flag needs") ||
			strings.Contains(errString, "invalid argument")
		commandError := strings.Contains(errString, unknownCommandMessage)

		// filter for known cobra errors, since cobra errors shall trigger a fallback, but not others.
		if commandError {
			resultError = handleErrorFallbackToLegacyCLI
		} else if flagError {
			// handle flag errors explicitly via help(): user-doc markdown when available, otherwise Cobra help
			resultError = handleErrorShowHelp
		}
	}

	return resultError
}

func doctorTip(isCI bool) string {
	if isCI {
		return "Give the snyk doctor your logs to debug: `snyk doctor --input <log-file>`"
	}
	return "Try snyk doctor: `snyk <command> -d 2>&1 | snyk doctor --stdin`"
}

func (r *cliRun) displayError(ctx context.Context, err error, userInterface ui.UserInterface, isCI bool) {
	if err != nil {
		_, isExitError := err.(*exec.ExitError)
		_, isErrorWithCode := err.(*cli_errors.ErrorWithExitCode)
		if isExitError || isErrorWithCode || errorHasBeenShown(err) {
			return
		}

		if r.config.GetBool(output_workflow.OUTPUT_CONFIG_KEY_JSON) {
			message := getErrorMessage(err)

			jsonError := JsonErrorStruct{
				Ok:       false,
				ErrorMsg: message,
				Path:     r.config.GetString(configuration.INPUT_DIRECTORY),
			}

			jsonErrorBuffer, _ := json.MarshalIndent(jsonError, "", "  ")
			// This document is the command's structured output, so it goes to
			// stdout; OutputError would route it to stderr in structured mode.
			_ = userInterface.Output(string(jsonErrorBuffer))
		} else {
			ctx = context.WithValue(ctx, uitypes.ErrorTipKey, doctorTip(isCI))
			uiError := userInterface.OutputError(err, ui.WithContext(ctx))
			if uiError != nil {
				r.logger.Err(uiError).Msg("ui failed to show error")
			}
		}
	}
}

func handleRetryNotification(engine workflow.Engine, logger *zerolog.Logger, err error) {
	if userInterface := engine.GetUserInterface(); userInterface != nil {
		if outputErr := userInterface.OutputError(err); outputErr != nil {
			logger.Warn().Err(outputErr).Msg("failed to show rate-limit retry warning")
		}
	} else {
		logger.Warn().Msg("rate-limit retry warning not shown: user interface not attached")
	}

	if engineAnalytics := engine.GetAnalytics(); engineAnalytics != nil {
		engineAnalytics.AddError(err)
	} else {
		logger.Warn().Msg("rate-limit retry not recorded in analytics: collector not initialized")
	}
}

// tearDown handles sending analytics and instrumentation
// It is used both for normal exit and signal-triggered exit
func (r *cliRun) tearDown(ctx context.Context, err error, errorList []error, startTime time.Time, ua networking.UserAgentInfo, cliAnalytics analytics.Analytics) int {
	// The command may have stored tokens in the configuration, for example by refreshing them. Scrub them from the
	// teardown and the footer. This also runs for the teardown of the timeout.
	r.scrubConfigurationSecrets()

	// Create a context with timeout for teardown operations to ensure we don't hang indefinitely
	teardownCtx, cancel := context.WithTimeout(ctx, teardownTimeout)
	defer cancel()

	// Populated here (post-command) rather than at startup so the analytics scrub chokepoint
	// (which reads logging.REDACTION_TERMS off of config) sees these terms on every run, not
	// just under --debug, without forcing an ORGANIZATION/ORGANIZATION_SLUG network lookup
	// before the command's own requests run.
	// A profile or SNYK_CONFIG_FILE that cannot be used must not make the report fall back to other credentials.
	if r.configErr != nil {
		r.logger.Printf("Not reporting this command, its configuration cannot be used: %v", r.configErr)
	} else {
		populateRedactionTerms(r.config, r.engine)
	}

	outputError := err
	allErrors := errorList

	if cli_errors.IsFailure(err) {
		allErrors, outputError = processError(err, errorList)
		if explained := explainIgnoredConfigFile(teardownCtx, r.engine, r.config, outputError); explained != nil {
			outputError = explained
			allErrors = append([]error{explained}, allErrors...)
		}
	}

	for _, tempError := range allErrors {
		if tempError != nil {
			cliAnalytics.AddError(tempError)
		}
	}

	exitCode := cliv2.DeriveExitCode(outputError)
	r.logger.Printf("Deriving Exit Code %d (cause: %v)", exitCode, outputError)

	r.displayError(ctx, outputError, r.engine.GetUserInterface(), cliAnalytics.IsCiEnvironment())

	if r.configErr == nil {
		r.updateInstrumentationDataBeforeSending(cliAnalytics, startTime, ua, exitCode)

		if !r.config.GetBool(configuration.ANALYTICS_DISABLED) {
			r.sendAnalytics(teardownCtx, cliAnalytics)
		}
		r.sendInstrumentation(teardownCtx, cliAnalytics.GetInstrumentation())
	}

	// cleanup resources in use
	// WARNING: deferred actions will execute AFTER cleanup; only defer if not impacted by this
	cleanupOptions := []workflow.EngineInvokeOption{
		workflow.WithContext(teardownCtx),
		workflow.WithoutPreInvokeHooks(),
		workflow.WithoutPostInvokeHooks(),
	}
	if r.configErr != nil {
		// nothing ran on the configuration, the cleanup only removes what the process created
		cleanupOptions = append(cleanupOptions, workflow.WithConfig(r.config.Clone()))
	}
	if _, cleanupErr := r.engine.Invoke(basic_workflows.WORKFLOWID_GLOBAL_CLEANUP, cleanupOptions...); cleanupErr != nil {
		r.logger.Printf("Failed to cleanup %v", cleanupErr)
	}

	if r.config.GetBool(configuration.DEBUG) && r.configErr == nil {
		r.writeLogFooter(exitCode, allErrors) //nolint:contextcheck // the footer repeats the startup header, which has no context
	}

	return exitCode
}

// keepSnykEnvForChildProcesses sets the gate that the Go extensions read through os.Environ, which is also what the
// legacy CLI inherits unless a caller replaces the subprocess environment (see PrepareV1EnvironmentVariables).
// A value from the user's environment is overwritten, so it can neither enable nor disable the gate.
func keepSnykEnvForChildProcesses() {
	if err := os.Setenv(constants.SNYK_INTERNAL_KEEP_SNYK_ENV, constants.SNYK_INTERNAL_KEEP_SNYK_ENV_ENABLED); err != nil {
		panic(err)
	}
}

func mainWithErrorCode(additionalExts []workflow.ExtensionInit) int {
	_, exitCode := execute(additionalExts)
	return exitCode
}

// execute runs the CLI and returns what the run worked on together with the exit code.
func execute(additionalExts []workflow.ExtensionInit) (*cliRun, int) {
	initDebugBuild()
	keepSnykEnvForChildProcesses()

	noopLogger := zerolog.New(io.Discard)
	r := &cliRun{logger: &noopLogger, interactionId: instrumentation.AssembleUrnFromUUID(uuid.NewString())}

	errorList := []error{}
	errorListMutex := sync.Mutex{}
	var finalExitCode int

	// preparing the possibility to tearDown from different threads while ensure it is only called once
	var tearDownOnce sync.Once

	// init context
	ctx := context.Background()
	ctx = context.WithValue(ctx, networking.InteractionIdKey, instrumentation.AssembleUrnFromUUID(r.interactionId))

	if isVersionRequest(os.Args[1:]) {
		return r, runVersionCommand(ctx, os.Args[1:], os.Stdout)
	}

	startTime := time.Now()
	var err error
	rInfo := runtimeinfo.New(runtimeinfo.WithName("snyk-cli"), runtimeinfo.WithVersion(cliv2.GetFullVersion()))

	helpDocs := helpdocs.DefaultCommandHelp()
	helpRouter := &helprouting.Router{
		LegacyHelp:   r.runLegacyHelp,
		OnHelpCalled: func() { r.helpProvided = true },
		HasUserDoc:   helpDocs.HasUserDoc,
	}
	rootCommand := r.prepareRootCommand(helpRouter)
	startupFlags := pflag.NewFlagSet("startup", pflag.ContinueOnError)
	startupFlags.ParseErrorsAllowlist.UnknownFlags = true
	startupFlags.SetOutput(io.Discard)
	startupFlags.AddFlagSet(rootCommand.PersistentFlags())
	startupFlags.StringP("help", "h", "", "")
	startupFlags.Lookup("help").NoOptDefVal = "true"
	// omit the first arg which is always `snyk`
	_ = startupFlags.Parse(os.Args[1:])

	// create engine
	// read before the configuration exists, because it selects the file the configuration reads
	configFile := os.Getenv(constants.SNYK_CONFIG_FILE_ENV)
	r.config, err = configuration.NewWithError(
		configFileOption(configFile),
		configuration.WithSupportedEnvVars("NODE_EXTRA_CA_CERTS"),
		configuration.WithSupportedEnvVarPrefixes("snyk_", "internal_", "test_"),
		configuration.WithCachingEnabled(configuration.NoCacheExpiration),
	)
	r.configErr = configFileError(err)
	err = r.config.AddFlagSet(rootCommand.PersistentFlags())
	if err != nil {
		_, _ = fmt.Fprintln(os.Stderr, "Failed to add flags to root command", err)
	}

	// ensure to init configuration before using it
	initApplicationConfiguration(r.config)
	// read before the configuration of the run is replaced by the one of its profile, see selectProfile
	r.profileName = r.config.GetString(profile.ConfigKey)

	debugEnabled := r.config.GetBool(configuration.DEBUG)

	var scrubbedLogger logging.ScrubbingLogWriter
	r.logger, scrubbedLogger = initDebugLogger(r.config)
	r.scrubber = scrubbedLogger
	r.engine = app.CreateAppEngineWithOptions(app.WithZeroLogger(r.logger), app.WithConfiguration(r.config), app.WithRuntimeInfo(rInfo))

	r.config.AddDefaultValue(configuration.FF_OAUTH_AUTH_FLOW_ENABLED, defaultOAuthFF())
	r.config.AddDefaultValue(configuration.FF_TRANSFORMATION_WORKFLOW, configuration.StandardDefaultValueFunction(true))
	r.config.AddDefaultValue(configuration.NETWORK_REQUEST_RETRY_ALLOWED_PATHS, defaultNetworkRequestRetryAllowedPaths())

	// init NetworkAccess
	ua := networking.UserAgent(networking.UaWithConfig(r.config), networking.UaWithRuntimeInfo(rInfo), networking.UaWithOS(internalOS))
	networkAccess := r.engine.GetNetworkAccess()
	networkAccess.AddErrorHandler(func(err error, ctx context.Context) error {
		if err == nil {
			return nil
		}

		// Retry notifications arrive as catalog errors with RetryAttemptError as cause.
		// Show UI warning, record in analytics, but don't collect as a command error.
		var retryErr *middleware.RetryAttemptError
		if errors.As(err, &retryErr) {
			handleRetryNotification(r.engine, r.logger, err)
			return nil
		}

		errorListMutex.Lock()
		defer errorListMutex.Unlock()

		errorList = append(errorList, err)
		return err
	})
	networkAccess.AddHeaderField("x-snyk-cli-version", cliv2.GetFullVersion())
	networkAccess.AddHeaderField("snyk-interaction-id", instrumentation.AssembleUrnFromUUID(r.interactionId))
	networkAccess.AddHeaderField(
		"User-Agent",
		ua.String(),
	)
	network_utils.AddSnykRequestId(networkAccess)

	// initialize the extensions -> they register themselves at the engine
	initExtensions(r.engine, additionalExts)
	applyStartupValues(r.config)

	// init engine
	err = r.engine.Init()

	// The profile is selected here and not earlier: a profile is derived from the registrations of the default configuration
	// (default functions, alternative keys, key dependencies, flag sets, env prefixes) but not from its values. The extensions
	// register theirs in engine.Init, and the defaults above are added before it, so Init is the earliest point at which that
	// configuration is complete. The engine's profile registry exists only once the engine does. Keep this before setTimeout,
	// whose teardown reads the configuration. The startup values are applied again because a derived configuration has none.
	// A failed Init selects nothing, nor does an unusable SNYK_CONFIG_FILE, whose error a profile error would hide.
	if err == nil && r.configErr == nil {
		r.selectProfile()
		applyStartupValues(r.config)
	}

	// The writer knows the secrets of the default configuration. Add those of the configuration of the run, which is the
	// one of the profile when one is selected, before anything else is logged.
	r.scrubConfigurationSecrets()

	// A configuration that cannot be used fails the run before any command runs: not a command, not the legacy CLI, not
	// help, and not the debug header, which looks up the organization and would describe the default configuration. The
	// error is displayed by the teardown, which cleans up without reporting, as for any failed run. The engine's default
	// user interface shows the error.
	if r.configErr != nil {
		return r, r.tearDown(ctx, r.configErr, errorList, startTime, ua, r.engine.GetAnalytics())
	}

	// We want to scrub the debug log of sensitive information. Since we have a list of commands we know can occur, we can intersect that with arguments we don't recognize, and automatically scrub all those from the logs.
	if debugEnabled {
		termsToRedact := populateRedactionTerms(r.config, r.engine)
		scrubbedLogger.AddTermsToReplace(termsToRedact)
		r.writeLogHeader()
	}

	if err != nil {
		r.logger.Print("Failed to init Workflow Engine!", err)
		return r, constants.SNYK_EXIT_CODE_ERROR
	}

	// add output flags as persistent flags
	outputWorkflow, _ := r.engine.GetWorkflow(localworkflows.WORKFLOWID_OUTPUT_WORKFLOW)
	outputFlags := workflow.FlagsetFromConfigurationOptions(outputWorkflow.GetConfigurationOptions())
	rootCommand.PersistentFlags().AddFlagSet(outputFlags)

	// add workflows as commands
	r.createCommandsForWorkflows(rootCommand)

	// init Analytics
	cliAnalytics := r.engine.GetAnalytics()
	cliAnalytics.SetVersion(cliv2.GetFullVersion())
	cliAnalytics.SetCmdArguments(os.Args)
	cliAnalytics.SetOperatingSystem(internalOS)
	cliAnalytics.GetInstrumentation().SetUserAgent(ua)
	cliAnalytics.GetInstrumentation().SetInteractionId(instrumentation.AssembleUrnFromUUID(r.interactionId))
	cliAnalytics.GetInstrumentation().SetCategory(instrumentation.DetermineCategory(os.Args, r.engine))
	cliAnalytics.GetInstrumentation().SetStage(instrumentation.DetermineStage(cliAnalytics.IsCiEnvironment()))
	cliAnalytics.GetInstrumentation().SetStatus(analytics.Success)
	persona.Report(cliAnalytics)

	r.setTimeout(func() {
		tearDownOnce.Do(func() {
			errorListMutex.Lock()
			errorListCopy := append([]error{}, errorList...)
			errorListMutex.Unlock()

			exitCode := r.tearDown(ctx, context.DeadlineExceeded, errorListCopy, startTime, ua, cliAnalytics)
			os.Exit(exitCode)
		})
	})

	// run the extensible cli
	err = rootCommand.ExecuteContext(ctx)

	// fallback to the legacy cli or show help
	handleErrorResult := r.handleError(err)
	switch handleErrorResult {
	case handleErrorFallbackToLegacyCLI:
		// when falling back to TS cli, make sure the
		_ = rootCommand.ParseFlags(os.Args)
		if err := r.config.AddFlagSet(rootCommand.LocalFlags()); err != nil {
			r.logger.Printf("failed to add flagset: %v", err)
		}

		r.logger.Printf("Using Legacy CLI to serve the command. (reason: %v)", err)
		err = r.defaultCmd(os.Args[1:])
	case handleErrorShowHelp:
		err = helpRouter.Help(nil, rootCommand, os.Args[1:])
	case handleErrorUnhandled:
		// ignore
	}

	tearDownOnce.Do(func() {
		errorListMutex.Lock()
		errorListCopy := append([]error{}, errorList...)
		errorListMutex.Unlock()

		finalExitCode = r.tearDown(ctx, err, errorListCopy, startTime, ua, cliAnalytics)
	})

	return r, finalExitCode
}

// scrubConfigurationSecrets adds the secrets the configuration of the run holds to the scrubbing log writer.
// Secrets that are already known are not an issue.
func (r *cliRun) scrubConfigurationSecrets() {
	if r.scrubber == nil {
		return
	}
	logging.AddSecretsFromConfig(r.scrubber, r.config)
}

// populateRedactionTerms computes likely-secret literal values (unrecognized CLI
// arguments and environment variables) and records them on config under
// logging.REDACTION_TERMS, so the analytics scrub chokepoint can redact
// them regardless of whether debug logging is enabled.
func populateRedactionTerms(config configuration.Configuration, engine workflow.Engine) []string {
	knownTerms, _ := instrumentation.GetKnownCommandsAndFlags(engine)
	knownTerms = append(knownTerms, config.GetString(configuration.API_URL), config.GetString(configuration.ORGANIZATION), config.GetString(configuration.ORGANIZATION_SLUG), config.GetString(configuration.INTEGRATION_NAME), config.GetString(configuration.INTEGRATION_VERSION), config.GetString(configuration.INTEGRATION_ENVIRONMENT), config.GetString(configuration.INTEGRATION_ENVIRONMENT_VERSION), config.GetString(clientMachineIdConfigKey), config.GetString(AgentSessionIdConfigKey))
	// AI_AGENT is trusted verbatim by agent.DetectAgent, and persona.Report
	// falls back to that same raw value whenever the Harness name/version split
	// or canonicalisation does not apply, so its raw value needs the same
	// exclusion as the client machine id above. GetUnknownParameters tokenizes
	// its input on whitespace, so a multi-word value only excludes as a whole if
	// each of its words is excluded too. persona.Report reports the canonical
	// name and version from SplitVersion, which can differ from the raw value
	// (e.g. "claude-code_2-1-310_agent" -> "claude_code" / "2.1.310"), so those
	// are excluded as well, or any env var or argument that happens to equal
	// them gets the reported values redacted to ***.
	if detectedAgent, ok := agent.DetectAgent(); ok {
		name, version := agent.SplitVersion(detectedAgent)
		knownTerms = append(knownTerms, detectedAgent, name, version)
		knownTerms = append(knownTerms, strings.Fields(detectedAgent)...)
	}
	// Resolving an unset tenant would look it up over the network on every command, and a looked-up tenant never appears in the arguments or environment.
	// IsSet misses the SNYK_CFG_TENANT alternative key, which would get the tenant redacted.
	if len(config.GetAllKeysThatContainValues(configuration.TENANT)) > 0 {
		knownTerms = append(knownTerms, config.GetString(configuration.TENANT))
	}
	// Without an override, resolving the machine id here could create the machine id file just to build redaction terms.
	if config.IsSet(configuration.MACHINE_ID) {
		if machine, ok := config.Get(configuration.MACHINE_ID).(runtimeinfo.Machine); ok {
			knownTerms = append(knownTerms, machine.ID)
		}
	}
	// The debug header shows the SNYK_CONFIG_FILE path, so every word the sweep below would take from it is known.
	knownTerms = append(knownTerms, cliv2utils.GetUnknownParameters([]string{os.Getenv(constants.SNYK_CONFIG_FILE_ENV)}, nil, nil)...)
	termsToRedact := cliv2utils.GetUnknownParameters(os.Args[1:], os.Environ(), knownTerms)
	config.Set(logging.REDACTION_TERMS, termsToRedact)
	return termsToRedact
}

func processError(err error, errorList []error) ([]error, error) {
	// ensure to use generic fallback error catalog error if no other is available
	resultError := decorateError(err)
	resultErrorList := errorList

	// filter legacycli terminate errors since it is only used for internal purposes
	if exitErr, isExitError := resultError.(*exec.ExitError); isExitError && exitErr.ExitCode() == constants.SNYK_EXIT_CODE_TS_CLI_TERMINATED {
		resultError = nil
	}

	// ensure to have all errors in the list for analytics, determining the most relevant error to surface to the user ...
	if resultError != nil {
		resultErrorList = append([]error{resultError}, resultErrorList...)
	}

	// determine the most relevant error to surface to the user and derive the exit code from
	resultError = cli_errors.FindMostRelevantError(resultErrorList)

	// ensure to apply exit code mapping based on errors
	if exitCode := mapErrorToExitCode(resultError); exitCode != unsetExitCode {
		resultError = createErrorWithExitCode(exitCode, resultError)
	}
	return resultErrorList, resultError
}

func (r *cliRun) setTimeout(onTimeout func()) {
	timeout := r.config.GetInt(configuration.TIMEOUT)
	if timeout == 0 {
		return
	}
	r.logger.Printf("Command timeout set for %d seconds", timeout)
	go func() {
		const gracePeriodForSubProcesses = 3
		<-time.After(time.Duration(timeout+gracePeriodForSubProcesses) * time.Second)
		onTimeout()
	}()
}

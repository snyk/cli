package core

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/snyk/error-catalog-golang-public/cli"
	"github.com/snyk/error-catalog-golang-public/snyk"
	"github.com/snyk/go-application-framework/pkg/auth"
	"github.com/snyk/go-application-framework/pkg/configuration"
	"github.com/snyk/go-application-framework/pkg/workflow"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/snyk/cli/cliv2/internal/cliv2"
	"github.com/snyk/cli/cliv2/internal/constants"
	"github.com/snyk/cli/cliv2/pkg/basic_workflows"
)

func Test_configFileError(t *testing.T) {
	t.Setenv("HOME", "")
	t.Setenv("USERPROFILE", "")
	_, noHomeErr := configuration.NewWithError(configFileOption(""))
	require.ErrorIs(t, noHomeErr, configuration.ErrNoHomeDirectory)

	tests := []struct {
		name    string
		err     error
		invalid bool
	}{
		{name: "no error"},
		{name: "no home directory", err: noHomeErr},
		{
			name:    "unusable file",
			err:     fmt.Errorf("%w: /dir/snyk.json is not valid JSON", configuration.ErrPinnedFileUnusable),
			invalid: true,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := configFileError(tc.err)

			if !tc.invalid {
				require.NoError(t, err)
				return
			}
			catalogErr := requireCatalogError(t, err, cli.NewConfigFileInvalidError("").ErrorCode)
			assert.Equal(t, "SNYK_CONFIG_FILE: "+tc.err.Error(), catalogErr.Detail)
			assert.ErrorIs(t, catalogErr.Cause, configuration.ErrPinnedFileUnusable)
		})
	}
}

func Test_explainIgnoredConfigFile(t *testing.T) {
	unauthorised := snyk.NewUnauthorisedError("")
	const (
		shadowedDetail = "%[1]s is not read because %[2]s exists and takes precedence, and it holds no credentials. Set SNYK_CONFIG_FILE to the absolute path of %[1]s, run `snyk auth`, or set SNYK_TOKEN."
		noHomeDetail   = "%[1]s is not read because the home directory could not be determined. Set HOME (USERPROFILE on Windows) to an absolute path, set SNYK_CONFIG_FILE to the absolute path of %[1]s, run `snyk auth`, or set SNYK_TOKEN."
	)

	tests := []struct {
		name          string
		err           error
		token         string
		expiredOAuth  bool
		noIgnoredFile bool
		defaultFile   bool
		noHome        bool
		pinned        bool
		cancelled     bool
		wantExplained bool
		wantDetail    string
		wantRefreshes int32
	}{
		{name: "unauthorised with a working directory file that is read", err: unauthorised},
		{name: "unauthorised with a default file without credentials", err: unauthorised, defaultFile: true, wantExplained: true, wantDetail: shadowedDetail},
		{name: "missing token", err: cli.NewAuthConfigError(""), defaultFile: true, wantExplained: true, wantDetail: shadowedDetail},
		{name: "unauthorised among other errors", err: errors.Join(errors.New("exit status 2"), unauthorised), defaultFile: true, wantExplained: true, wantDetail: shadowedDetail},
		{name: "unauthorised without a home directory", err: unauthorised, noHome: true, wantExplained: true, wantDetail: noHomeDetail},
		{name: "unauthorised with a token", err: unauthorised, defaultFile: true, token: "a-token"},
		// the token refresh re-reads the default file, and fails before any request without one
		{name: "unauthorised with a token that cannot be refreshed", err: unauthorised, expiredOAuth: true, defaultFile: true, wantRefreshes: 1},
		{name: "unauthorised with an expired token without an ignored file", err: unauthorised, expiredOAuth: true, defaultFile: true, noIgnoredFile: true},
		{name: "unauthorised with an expired token after the teardown timed out", err: unauthorised, expiredOAuth: true, defaultFile: true, cancelled: true},
		{name: "unauthorised without an ignored file", err: unauthorised, defaultFile: true, noIgnoredFile: true},
		{name: "unauthorised with SNYK_CONFIG_FILE", err: unauthorised, defaultFile: true, pinned: true},
		{name: "another error", err: errors.New("something else failed"), defaultFile: true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("HOME", home)
			defaultFile := filepath.Join(home, ".config", "configstore", "snyk.json")
			if tc.noHome {
				t.Setenv("HOME", "")
				t.Setenv("USERPROFILE", "")
			}
			if tc.defaultFile {
				require.NoError(t, os.MkdirAll(filepath.Dir(defaultFile), 0o700))
				require.NoError(t, os.WriteFile(defaultFile, []byte(`{"org":"x"}`), 0o600))
			}
			workingDir := t.TempDir()
			t.Chdir(workingDir)
			ignoredFile := filepath.Join(workingDir, "snyk.json")
			if !tc.noIgnoredFile {
				require.NoError(t, os.WriteFile(ignoredFile, []byte(`{"api":"ignored-token"}`), 0o600))
			}
			configFile := ""
			if tc.pinned {
				configFile = filepath.Join(t.TempDir(), "snyk.json")
			}
			config := configuration.NewWithOpts(configFileOption(configFile))
			if tc.token != "" {
				config.Set(configuration.AUTHENTICATION_TOKEN, tc.token)
			}
			var refreshes atomic.Int32
			if tc.expiredOAuth {
				tokenServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					refreshes.Add(1)
					w.WriteHeader(http.StatusUnauthorized)
				}))
				t.Cleanup(tokenServer.Close)
				config.Set(configuration.FF_OAUTH_AUTH_FLOW_ENABLED, true)
				config.Set(configuration.API_URL, tokenServer.URL)
				config.Set(auth.CONFIG_KEY_OAUTH_TOKEN, `{"access_token":"a","refresh_token":"r","expiry":"2000-01-01T00:00:00Z"}`)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if tc.cancelled {
				cancel()
			}

			err := explainIgnoredConfigFile(ctx, workflow.NewWorkFlowEngine(config), config, tc.err)

			assert.Equal(t, tc.wantRefreshes, refreshes.Load())

			if !tc.wantExplained {
				assert.NoError(t, err)
				return
			}
			catalogErr := requireCatalogError(t, err, cli.NewConfigFileInWorkingDirectoryIgnoredError("").ErrorCode)
			assert.Equal(t, fmt.Sprintf(tc.wantDetail, ignoredFile, defaultFile), catalogErr.Detail)
			assert.Equal(t, tc.err, catalogErr.Cause)
		})
	}
}

func Test_explainIgnoredConfigFile_keepsTheExitCode(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	defaultFile := filepath.Join(home, ".config", "configstore", "snyk.json")
	require.NoError(t, os.MkdirAll(filepath.Dir(defaultFile), 0o700))
	require.NoError(t, os.WriteFile(defaultFile, []byte(`{"org":"x"}`), 0o600))
	t.Chdir(t.TempDir())
	require.NoError(t, os.WriteFile("snyk.json", []byte(`{"api":"ignored-token"}`), 0o600))
	err := createErrorWithExitCode(constants.SNYK_EXIT_CODE_EX_NOPERM, snyk.NewUnauthorisedError(""))
	config := configuration.NewWithOpts(configFileOption(""))

	explained := explainIgnoredConfigFile(context.Background(), workflow.NewWorkFlowEngine(config), config, err)

	_ = requireCatalogError(t, explained, cli.NewConfigFileInWorkingDirectoryIgnoredError("").ErrorCode)
	assert.Equal(t, constants.SNYK_EXIT_CODE_EX_NOPERM, cliv2.DeriveExitCode(explained))
}

// An unusable SNYK_CONFIG_FILE fails the run with SNYK-CLI-0041 before any command, the legacy CLI or help runs, also when
// a profile is requested. The profile is not selected and nothing is reported.
func Test_execute_anUnusableConfigFileFailsBeforeAnyCommand(t *testing.T) {
	for _, args := range [][]string{{"test-cmd"}, {"woof"}, {"--help"}} {
		t.Run(strings.Join(args, " "), func(t *testing.T) {
			server, log := newRequestLog(t)
			profileDir := t.TempDir()
			writeProfile(t, profileDir, "work", "work-token")
			t.Setenv("HOME", t.TempDir())
			t.Setenv("SNYK_CONFIG_PROFILE_DIR", profileDir)
			t.Setenv("SNYK_API", server.URL)
			t.Setenv(constants.SNYK_CONFIG_FILE_ENV, "snyk.json")

			oldArgs := append([]string{}, os.Args...)
			os.Args = append([]string{"snyk", "--" + profileFlag + "=work"}, args...)
			defer func() { os.Args = oldArgs }()

			var commandRuns, legacyRuns int
			extension := func(engine workflow.Engine) error {
				if err := registerCountingWorkflow(engine, workflow.NewWorkflowIdentifier("test-cmd"), &commandRuns); err != nil {
					return err
				}
				return registerCountingWorkflow(engine, basic_workflows.WORKFLOWID_LEGACY_CLI, &legacyRuns)
			}

			var r *cliRun
			var exitCode int
			stdout := captureFile(t, &os.Stdout, func() {
				r, exitCode = execute([]workflow.ExtensionInit{extension})
			})

			assert.Equal(t, constants.SNYK_EXIT_CODE_ERROR, exitCode)
			_ = requireCatalogError(t, r.configErr, cli.NewConfigFileInvalidError("").ErrorCode)
			assert.Contains(t, stdout, "SNYK-CLI-0041", "the error is displayed")
			assert.Equal(t, 0, commandRuns, "the command does not run")
			assert.Equal(t, 0, legacyRuns, "the legacy CLI does not run")
			assert.Empty(t, log.all(), "nothing is sent")
			assert.NotEqual(t, "work-token", r.config.GetString(configuration.AUTHENTICATION_TOKEN), "the profile is not selected")
		})
	}
}

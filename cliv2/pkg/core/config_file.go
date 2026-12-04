package core

import (
	"context"
	"errors"
	"fmt"

	"github.com/snyk/error-catalog-golang-public/cli"
	"github.com/snyk/error-catalog-golang-public/snyk"
	"github.com/snyk/error-catalog-golang-public/snyk_errors"
	"github.com/snyk/go-application-framework/pkg/configuration"
	"github.com/snyk/go-application-framework/pkg/workflow"

	"github.com/snyk/cli/cliv2/internal/constants"
	cli_errors "github.com/snyk/cli/cliv2/internal/errors"
)

// configFileOption selects the file named by SNYK_CONFIG_FILE, else snyk.json in the configstore directory.
func configFileOption(configFile string) configuration.Opts {
	if configFile == "" {
		return configuration.WithFiles("snyk")
	}
	return configuration.WithPinnedFile(configFile)
}

// checkConfigFile returns SNYK-CLI-0041 when config cannot read and write the file named by SNYK_CONFIG_FILE.
func checkConfigFile(ctx context.Context, config configuration.Configuration) error {
	// a default storage that cannot be used must not block commands that don't persist values
	if err := configuration.CheckStorage(ctx, config); errors.Is(err, configuration.ErrPinnedFileUnusable) {
		return cli.NewConfigFileInvalidError(
			fmt.Sprintf("%s: %s", constants.SNYK_CONFIG_FILE_ENV, err),
			snyk_errors.WithCause(err),
		)
	}
	return nil
}

// explainIgnoredConfigFile returns SNYK-CLI-0040, caused by err, when err says the command is not authenticated, requests
// to the API carry no credentials, and a configuration file in the working directory was ignored. Otherwise it returns err.
func explainIgnoredConfigFile(engine workflow.Engine, config configuration.Configuration, err error) error {
	if !cli_errors.HasErrorCode(err, snyk.NewUnauthorisedError("").ErrorCode, cli.NewAuthConfigError("").ErrorCode) {
		return err
	}
	// without the headers, for example after a failed token refresh, err is the more accurate error
	if headers, headersErr := apiRequestHeaders(engine, config); headersErr != nil || headers.Get("Authorization") != "" {
		return err
	}
	ignored := configuration.WorkingDirConfigFile(config)
	if ignored == "" {
		return err
	}
	return cli.NewConfigFileInWorkingDirectoryIgnoredError(
		fmt.Sprintf("%s is ignored for security reasons. Set %s to its absolute path, run `snyk auth`, or set SNYK_TOKEN.", ignored, constants.SNYK_CONFIG_FILE_ENV),
		snyk_errors.WithCause(err),
	)
}

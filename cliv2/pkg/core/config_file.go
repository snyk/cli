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

// configFileError returns SNYK-CLI-0041 when err, the error of configuration.NewWithError, says the file named by
// SNYK_CONFIG_FILE cannot be used, and nil otherwise.
func configFileError(err error) error {
	// a default file without a home directory must not block commands that don't persist values
	if errors.Is(err, configuration.ErrPinnedFileUnusable) {
		return cli.NewConfigFileInvalidError(
			fmt.Sprintf("%s: %s", constants.SNYK_CONFIG_FILE_ENV, err),
			snyk_errors.WithCause(err),
		)
	}
	return nil
}

// explainIgnoredConfigFile returns SNYK-CLI-0040, caused by err, when err says the command is not authenticated, requests
// to the API carry no credentials, and a configuration file in the working directory is not read, because the file in
// the configstore directory takes precedence or the home directory is unknown. Otherwise it returns nil.
func explainIgnoredConfigFile(ctx context.Context, engine workflow.Engine, config configuration.Configuration, err error) error {
	if !cli_errors.HasErrorCode(err, snyk.NewUnauthorisedError("").ErrorCode, cli.NewAuthConfigError("").ErrorCode) {
		return nil
	}
	ignored := configuration.WorkingDirConfigFile(config)
	if ignored == "" {
		return nil
	}
	if headers, headersErr := apiRequestHeaders(ctx, engine, config); headersErr != nil || headers.Get("Authorization") != "" {
		return nil //nolint:nilerr // without the headers, for example after a failed token refresh, err is the more accurate error
	}
	return cli.NewConfigFileInWorkingDirectoryIgnoredError(
		ignoredConfigFileDetail(ignored, configuration.StorageLocation(config)),
		snyk_errors.WithCause(err),
	)
}

func ignoredConfigFileDetail(ignored, storageLocation string) string {
	if storageLocation == "" {
		return fmt.Sprintf("%s is not read because the home directory could not be determined. Set HOME (USERPROFILE on Windows) to an absolute path, set %s to the absolute path of %s, run `snyk auth`, or set SNYK_TOKEN.", ignored, constants.SNYK_CONFIG_FILE_ENV, ignored)
	}
	return fmt.Sprintf("%s is not read because %s exists and takes precedence, and it holds no credentials. Set %s to the absolute path of %s, run `snyk auth`, or set SNYK_TOKEN.", ignored, storageLocation, constants.SNYK_CONFIG_FILE_ENV, ignored)
}

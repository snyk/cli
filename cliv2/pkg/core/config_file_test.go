package core

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/snyk/error-catalog-golang-public/cli"
	"github.com/snyk/error-catalog-golang-public/snyk"
	"github.com/snyk/go-application-framework/pkg/auth"
	"github.com/snyk/go-application-framework/pkg/configuration"
	"github.com/snyk/go-application-framework/pkg/workflow"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/snyk/cli/cliv2/internal/cliv2"
	"github.com/snyk/cli/cliv2/internal/constants"
)

func Test_checkConfigFile(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	corruptFile := filepath.Join(t.TempDir(), "snyk.json")
	nulFile := filepath.Join(t.TempDir(), "snyk\x00.json")

	tests := []struct {
		name       string
		configFile string
		content    string
		noHome     bool
		wantDetail string
	}{
		{name: "not set", configFile: ""},
		{name: "not set without a home directory", configFile: "", noHome: true},
		{name: "usable file", configFile: filepath.Join(t.TempDir(), "snyk.json")},
		{
			name:       "relative path",
			configFile: "snyk.json",
			wantDetail: "SNYK_CONFIG_FILE: the configured configuration file cannot be used: configuration file \"snyk.json\" is not an absolute path",
		},
		{
			name:       "NUL byte",
			configFile: nulFile,
			wantDetail: "SNYK_CONFIG_FILE: the configured configuration file cannot be used: configuration file path contains a NUL byte",
		},
		{
			name:       "corrupt file",
			configFile: corruptFile,
			content:    "{",
			wantDetail: fmt.Sprintf("SNYK_CONFIG_FILE: the configured configuration file cannot be used: %s is not valid JSON: unexpected end of JSON input", corruptFile),
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if tc.noHome {
				t.Setenv("HOME", "")
			}
			if tc.content != "" {
				require.NoError(t, os.WriteFile(tc.configFile, []byte(tc.content), 0o600))
			}
			config := configuration.NewWithOpts(configFileOption(tc.configFile))

			err := checkConfigFile(t.Context(), config)

			if tc.wantDetail == "" {
				require.NoError(t, err)
				return
			}
			catalogErr := requireCatalogError(t, err, cli.NewConfigFileInvalidError("").ErrorCode)
			assert.Equal(t, tc.wantDetail, catalogErr.Detail)
			assert.ErrorIs(t, err, configuration.ErrPinnedFileUnusable)
		})
	}
}

func Test_checkConfigFile_readOnlyDirectory(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("directory permissions do not stop this user from writing")
	}
	dir := t.TempDir()
	configFile := filepath.Join(dir, "snyk.json")
	require.NoError(t, os.WriteFile(configFile, []byte(`{"api":"a-token"}`), 0o600))
	require.NoError(t, os.Chmod(dir, 0o500))
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	config := configuration.NewWithOpts(configFileOption(configFile))

	err := checkConfigFile(t.Context(), config)

	catalogErr := requireCatalogError(t, err, cli.NewConfigFileInvalidError("").ErrorCode)
	assert.Equal(t, fmt.Sprintf("SNYK_CONFIG_FILE: the configured configuration file cannot be used: the configuration storage cannot be locked: open %s.lock: permission denied", configFile), catalogErr.Detail)
	assert.ErrorIs(t, err, configuration.ErrPinnedFileUnusable)
	assert.ErrorIs(t, err, configuration.ErrStorageUnwritable)
}

func Test_checkConfigFile_unreadableFile(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("file permissions do not stop this user from reading")
	}
	configFile := filepath.Join(t.TempDir(), "snyk.json")
	require.NoError(t, os.WriteFile(configFile, []byte(`{"api":"a-token"}`), 0o000))
	config := configuration.NewWithOpts(configFileOption(configFile))

	err := checkConfigFile(t.Context(), config)

	catalogErr := requireCatalogError(t, err, cli.NewConfigFileInvalidError("").ErrorCode)
	assert.Equal(t, fmt.Sprintf("SNYK_CONFIG_FILE: the configured configuration file cannot be used: open %s: permission denied", configFile), catalogErr.Detail)
}

func Test_checkConfigFile_busyFile(t *testing.T) {
	configFile := filepath.Join(t.TempDir(), "snyk.json")
	config := configuration.NewWithOpts(configFileOption(configFile))
	holder := configuration.NewJsonStorage(configFile)
	require.NoError(t, holder.Lock(t.Context(), time.Millisecond))
	t.Cleanup(func() { _ = holder.Unlock() })

	t.Run("deadline gives SNYK-CLI-0041 with exit code 2", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
		defer cancel()

		err := checkConfigFile(ctx, config)
		_, processed := (&cliRun{}).processError(err, nil)

		catalogErr := requireCatalogError(t, err, cli.NewConfigFileInvalidError("").ErrorCode)
		assert.Equal(t, "SNYK_CONFIG_FILE: the configured configuration file cannot be used: the configuration storage cannot be locked: context deadline exceeded", catalogErr.Detail)
		assert.ErrorIs(t, err, configuration.ErrStorageBusy)
		assert.Equal(t, constants.SNYK_EXIT_CODE_ERROR, cliv2.DeriveExitCode(processed))
	})

	t.Run("canceled context is not SNYK-CLI-0041", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		cancel()

		require.ErrorIs(t, configuration.CheckStorage(ctx, config), context.Canceled)
		require.NoError(t, checkConfigFile(ctx, config))
	})
}

func Test_checkConfigFile_unusableDefaultStorageIsNotAnError(t *testing.T) {
	t.Run("read-only home directory", func(t *testing.T) {
		if runtime.GOOS == "windows" || os.Geteuid() == 0 {
			t.Skip("directory permissions do not stop this user from writing")
		}
		home := t.TempDir()
		t.Setenv("HOME", home)
		require.NoError(t, os.Chmod(home, 0o500))
		t.Cleanup(func() { _ = os.Chmod(home, 0o700) })
		config := configuration.NewWithOpts(configFileOption(""))

		require.ErrorIs(t, configuration.CheckStorage(t.Context(), config), configuration.ErrStorageUnwritable)
		require.NoError(t, checkConfigFile(t.Context(), config))
	})

	t.Run("default file locked by another process", func(t *testing.T) {
		home := t.TempDir()
		t.Setenv("HOME", home)
		config := configuration.NewWithOpts(configFileOption(""))
		holder := configuration.NewJsonStorage(filepath.Join(home, ".config", "configstore", "snyk.json"))
		require.NoError(t, holder.Lock(t.Context(), time.Millisecond))
		t.Cleanup(func() { _ = holder.Unlock() })
		ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
		defer cancel()

		require.ErrorIs(t, configuration.CheckStorage(ctx, config), configuration.ErrStorageBusy)
		require.NoError(t, checkConfigFile(ctx, config))
	})
}

func Test_explainIgnoredConfigFile(t *testing.T) {
	unauthorised := snyk.NewUnauthorisedError("")

	tests := []struct {
		name          string
		err           error
		token         string
		expiredOAuth  bool
		noIgnoredFile bool
		defaultFile   bool
		pinned        bool
		wantExplained bool
	}{
		{name: "unauthorised", err: unauthorised, wantExplained: true},
		{name: "unauthorised with a default file without credentials", err: unauthorised, defaultFile: true, wantExplained: true},
		{name: "missing token", err: cli.NewAuthConfigError(""), wantExplained: true},
		{name: "unauthorised among other errors", err: errors.Join(errors.New("exit status 2"), unauthorised), wantExplained: true},
		{name: "unauthorised with a token", err: unauthorised, token: "a-token"},
		{name: "unauthorised with a token that cannot be refreshed", err: unauthorised, expiredOAuth: true},
		{name: "unauthorised without an ignored file", err: unauthorised, noIgnoredFile: true},
		{name: "unauthorised with SNYK_CONFIG_FILE", err: unauthorised, pinned: true},
		{name: "another error", err: errors.New("something else failed")},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("HOME", home)
			if tc.defaultFile {
				defaultFile := filepath.Join(home, ".config", "configstore", "snyk.json")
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
			if tc.expiredOAuth {
				config.Set(configuration.FF_OAUTH_AUTH_FLOW_ENABLED, true)
				config.Set(configuration.API_URL, "http://127.0.0.1:1")
				config.Set(auth.CONFIG_KEY_OAUTH_TOKEN, `{"access_token":"a","refresh_token":"r","expiry":"2000-01-01T00:00:00Z"}`)
			}

			err := explainIgnoredConfigFile(workflow.NewWorkFlowEngine(config), config, tc.err)

			if !tc.wantExplained {
				assert.Equal(t, tc.err, err)
				return
			}
			catalogErr := requireCatalogError(t, err, cli.NewConfigFileInWorkingDirectoryIgnoredError("").ErrorCode)
			assert.Equal(t, ignoredFile+" is ignored for security reasons. Set SNYK_CONFIG_FILE to its absolute path, run `snyk auth`, or set SNYK_TOKEN.", catalogErr.Detail)
			assert.Equal(t, tc.err, catalogErr.Cause)
		})
	}
}

func Test_processError_explainsIgnoredConfigFileAndKeepsTheExitCode(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Chdir(t.TempDir())
	require.NoError(t, os.WriteFile("snyk.json", []byte(`{"api":"ignored-token"}`), 0o600))
	err := createErrorWithExitCode(constants.SNYK_EXIT_CODE_EX_NOPERM, snyk.NewUnauthorisedError(""))

	config := configuration.NewWithOpts(configFileOption(""))
	r := &cliRun{config: config, engine: workflow.NewWorkFlowEngine(config)}

	_, explained := r.processError(err, nil)

	_ = requireCatalogError(t, explained, cli.NewConfigFileInWorkingDirectoryIgnoredError("").ErrorCode)
	assert.Equal(t, constants.SNYK_EXIT_CODE_EX_NOPERM, cliv2.DeriveExitCode(explained))
}

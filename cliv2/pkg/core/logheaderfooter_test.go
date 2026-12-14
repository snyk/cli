package core

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"testing"

	"github.com/rs/zerolog"
	"github.com/snyk/error-catalog-golang-public/cli"
	"github.com/snyk/go-application-framework/pkg/auth"
	"github.com/snyk/go-application-framework/pkg/configuration"
	"github.com/snyk/go-application-framework/pkg/configuration/profile"
	"github.com/snyk/go-application-framework/pkg/runtimeinfo"
	"github.com/snyk/go-application-framework/pkg/workflow"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/snyk/cli/cliv2/internal/constants"
)

func writeLogHeaderWithMachineID(t *testing.T, id string, err error) string {
	t.Helper()
	config := configuration.NewWithOpts()
	config.AddDefaultValue(configuration.MACHINE_ID, func(configuration.Configuration, any) (any, error) {
		return runtimeinfo.Machine{ID: id}, err
	})
	engine := workflow.NewWorkFlowEngine(config)
	engine.SetRuntimeInfo(runtimeinfo.New())

	var out bytes.Buffer
	logger := zerolog.New(&out)
	r := newTestRun()
	r.logger = &logger
	r.config = config
	r.engine = engine

	r.writeLogHeader()
	return out.String()
}

func Test_writeLogHeader_showsInteractionIdOfTheRun(t *testing.T) {
	config := configuration.NewWithOpts()
	engine := workflow.NewWorkFlowEngine(config)
	engine.SetRuntimeInfo(runtimeinfo.New())

	var out bytes.Buffer
	logger := zerolog.New(&out)
	r := newTestRun()
	r.logger, r.config, r.engine = &logger, config, engine
	r.interactionId = "run-1234"

	r.writeLogHeader()

	assert.Contains(t, out.String(), "Interaction:           run-1234")
}

func Test_writeLogHeader_showsTenant(t *testing.T) {
	config := configuration.NewWithOpts()
	config.Set(configuration.TENANT, "my-tenant")
	engine := workflow.NewWorkFlowEngine(config)
	engine.SetRuntimeInfo(runtimeinfo.New())

	var out bytes.Buffer
	logger := zerolog.New(&out)
	r := newTestRun()
	r.logger, r.config, r.engine = &logger, config, engine

	r.writeLogHeader()

	assert.Contains(t, out.String(), "Tenant:                my-tenant")
}

func Test_writeLogHeader_showsProfileAndConfigStorage(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	pinned := filepath.Join(t.TempDir(), "staging.json")

	tests := []struct {
		name        string
		opts        []configuration.Opts
		profile     string
		wantName    string
		wantStorage bool
	}{
		{name: "default file", opts: []configuration.Opts{configFileOption("")}, wantName: "default", wantStorage: true},
		{name: "SNYK_CONFIG_FILE", opts: []configuration.Opts{configFileOption(pinned)}, wantName: "default", wantStorage: true},
		{name: "named profile", opts: []configuration.Opts{configFileOption(pinned)}, profile: "staging", wantName: "staging", wantStorage: true},
		{name: "in memory", wantName: "default"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			config := configuration.NewWithOpts(tt.opts...)
			if tt.profile != "" {
				profile.SetMarker(config, tt.profile)
			}
			engine := workflow.NewWorkFlowEngine(config)
			engine.SetRuntimeInfo(runtimeinfo.New())

			var out bytes.Buffer
			logger := zerolog.New(&out)
			r := newTestRun()
			r.logger, r.config, r.engine = &logger, config, engine

			r.writeLogHeader()

			assert.Contains(t, out.String(), "Profile:               "+tt.wantName)
			location := configuration.StorageLocation(config)
			if !tt.wantStorage {
				assert.Empty(t, location)
				assert.NotContains(t, out.String(), "Config storage:")
				return
			}
			require.NotEmpty(t, location)
			assert.Contains(t, out.String(), "Config storage:        "+location)
		})
	}
}

func Test_writeLogHeader_scrubbedConfigStorageShowsFileFromEnvironment(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)

	tests := []struct {
		name     string
		path     string
		wantTail string
	}{
		{name: "outside the home directory", path: filepath.Join(t.TempDir(), "outside", "snyk.json"), wantTail: filepath.Join("outside", "snyk.json")},
		{name: "under the home directory", path: filepath.Join(home, "my config", "snyk.json"), wantTail: filepath.Join("my config", "snyk.json")},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			require.NoError(t, os.MkdirAll(filepath.Dir(tt.path), 0o700))
			t.Setenv(constants.SNYK_CONFIG_FILE_ENV, tt.path)
			config := configuration.NewWithOpts(configFileOption(tt.path))
			engine := workflow.NewWorkFlowEngine(config)
			engine.SetRuntimeInfo(runtimeinfo.New())

			var out bytes.Buffer
			logger, scrubber := initTestDebugLogger(&out, config)
			scrubber.AddTermsToReplace(populateRedactionTerms(config, engine))
			r := newTestRun()
			r.logger, r.config, r.engine = &logger, config, engine

			r.writeLogHeader()

			assert.Regexp(t, `Config storage: +.*`+regexp.QuoteMeta(string(filepath.Separator)+tt.wantTail), out.String())
			assert.NotContains(t, out.String(), home)
		})
	}
}

func Test_writeLogHeader_showsMachineID(t *testing.T) {
	out := writeLogHeaderWithMachineID(t, "0b6b2f6e-7f3c-4f53-a9c4-2f0c6a2b1d10", nil)

	assert.Contains(t, out, "Machine ID:            0b6b2f6e-7f3c-4f53-a9c4-2f0c6a2b1d10")
}

func Test_writeLogHeader_showsMachineIDFileUnreadableNextToTheID(t *testing.T) {
	unreadable := cli.NewMachineIDFileUnreadableError("The machine-scope shared machine id file at /etc/snyk/machine-id.json could not be read: permission denied")

	out := writeLogHeaderWithMachineID(t, "0b6b2f6e-7f3c-4f53-a9c4-2f0c6a2b1d10", unreadable)

	assert.Contains(t, out, "Machine ID:            0b6b2f6e-7f3c-4f53-a9c4-2f0c6a2b1d10")
	assert.Contains(t, out, "  Error:               SNYK-CLI-0030 Machine ID file unreadable: The machine-scope shared machine id file at /etc/snyk/machine-id.json could not be read: permission denied")
}

func Test_writeLogHeader_showsMachineIDUnavailableWithEveryReason(t *testing.T) {
	unreadable := cli.NewMachineIDFileUnreadableError("The user-scope shared machine id file at /home/u/.snyk/machine-id.json could not be read: permission denied")
	notPersisted := cli.NewMachineIDNotPersistedError("No machine id could be stored: permission denied")

	out := writeLogHeaderWithMachineID(t, "", errors.Join(runtimeinfo.ErrNoMachineID, errors.Join(unreadable, notPersisted)))

	assert.Contains(t, out, "Machine ID:            unavailable")
	assert.Contains(t, out, "  Error:               SNYK-CLI-0030 Machine ID file unreadable: The user-scope shared machine id file at /home/u/.snyk/machine-id.json could not be read: permission denied")
	assert.Contains(t, out, "  Error:               SNYK-CLI-0031 Machine ID not persisted: No machine id could be stored: permission denied")
	assert.NotContains(t, out, runtimeinfo.ErrNoMachineID.Error())
}

func Test_writeLogHeader_showsMessageOfNonCatalogMachineIDError(t *testing.T) {
	out := writeLogHeaderWithMachineID(t, "", errors.New("machine id storage is broken"))

	assert.Contains(t, out, "Machine ID:            unavailable")
	assert.Contains(t, out, "  Error:               failed to read machine id: machine id storage is broken")
}

func Test_writeLogHeader_keepsEachMachineIDErrorOnOneLine(t *testing.T) {
	notPersisted := cli.NewMachineIDNotPersistedError("No machine id could be stored: locking /etc/snyk/machine-id.json.lock: permission denied\nopen /home/u/.snyk/machine-id.json: permission denied")

	out := writeLogHeaderWithMachineID(t, "", errors.Join(runtimeinfo.ErrNoMachineID, notPersisted))

	assert.Contains(t, out, "  Error:               SNYK-CLI-0031 Machine ID not persisted: No machine id could be stored: locking /etc/snyk/machine-id.json.lock: permission denied; open /home/u/.snyk/machine-id.json: permission denied")
}

func Test_getAccessTokenLabel(t *testing.T) {
	tests := []struct {
		name     string
		token    string
		expected string
	}{
		{
			name:     "user access token",
			token:    "snyk_uat.1a2b3c4d.mySuperSecret_Token-Value.aChecksum_123-Value",
			expected: "access token (user)",
		},
		{
			name:     "service account access token",
			token:    "snyk_sat.abcd1234.anotherSecret_Token-Value.checksum456_Value",
			expected: "access token (service account)",
		},
		{
			name:     "unrecognized PAT-like token",
			token:    "snyk_other.12345678.someToken.checksum",
			expected: "access token",
		},
		{
			name:     "empty token",
			token:    "",
			expected: "access token",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := getAccessTokenLabel(tt.token)
			assert.Equal(t, tt.expected, result)
		})
	}
}

func Test_logHeaderAuthorizationInfo_showsCorrectTokenType(t *testing.T) {
	tests := []struct {
		name     string
		token    string
		expected string
	}{
		{
			name:     "user access token",
			token:    "snyk_uat.1a2b3c4d.mySuperSecret_Token-Value.aChecksum_123-Value",
			expected: "type=access token (user)",
		},
		{
			name:     "service account access token",
			token:    "snyk_sat.abcd1234.anotherSecret_Token-Value.checksum456_Value",
			expected: "type=access token (service account)",
		},
		{
			name:     "legacy UUID token",
			token:    "12345678-1234-1234-1234-123456789012",
			expected: "type=token",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			config := configuration.NewWithOpts()
			require.NoError(t, auth.RegisterActiveCredential(config))
			config.Set(configuration.AUTHENTICATION_TOKEN, tt.token)
			engine := workflow.NewWorkFlowEngine(config)
			engine.SetRuntimeInfo(runtimeinfo.New())

			var out bytes.Buffer
			logger := zerolog.New(&out)
			r := newTestRun()
			r.logger, r.config, r.engine = &logger, config, engine

			r.writeLogHeader()

			assert.Contains(t, out.String(), tt.expected)
		})
	}
}

package core

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/snyk/go-application-framework/pkg/configuration"
	"github.com/snyk/go-application-framework/pkg/signingservice"
	"github.com/snyk/go-application-framework/pkg/workflow"
)

// The signing daemon is a hidden workflow registered with the other framework extensions, so the CLI starts it as
// `snyk signing-service start` through the normal startup path.
func Test_initExtensions_RegistersTheHiddenSigningService(t *testing.T) {
	engine := workflow.NewWorkFlowEngine(configuration.NewWithOpts())
	initExtensions(engine, nil)
	require.NoError(t, engine.Init())

	entry, ok := engine.GetWorkflow(signingservice.WORKFLOWID)
	require.True(t, ok, "initExtensions must register the signing service")
	assert.False(t, entry.IsVisible(), "the signing service must stay hidden from snyk --help")
}

// bodysense-kernel is an upstream stdio provider for MemoFlow's single MCP exit.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/bodysense/api/internal/localbody"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

var version = "0.1.0"

type GetInput struct {
	ID string `json:"id,omitempty" jsonschema:"Optional object ID; omitted selects latest confirmed document"`
}
type EmptyInput struct{}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "bodysense kernel:", err)
		os.Exit(1)
	}
}
func run() error {
	data := flag.String("data-dir", "", "Host-resolved absolute profile plugin data directory")
	assets := flag.String("assets-dir", "", "Host-resolved absolute profile private assets directory")
	health := flag.Bool("healthcheck", false, "Open database, check health, then exit")
	flag.Parse()
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	service, err := localbody.Open(ctx, *data, *assets)
	if err != nil {
		return err
	}
	defer service.Close()
	if err := service.Health(ctx); err != nil {
		return err
	}
	if *health {
		return nil
	}
	server := mcp.NewServer(&mcp.Implementation{Name: "bodysense.body", Version: version}, nil)
	annotations := &mcp.ToolAnnotations{ReadOnlyHint: true, DestructiveHint: boolPtr(false), IdempotentHint: true, OpenWorldHint: boolPtr(false)}
	mcp.AddTool(server, &mcp.Tool{Name: "bodysense_body_summary", Description: "Read bounded local body summary; no clinical inference", Annotations: annotations}, func(ctx context.Context, _ *mcp.CallToolRequest, _ EmptyInput) (*mcp.CallToolResult, localbody.Projection, error) {
		p, e := service.BodySummary(ctx)
		return nil, p, e
	})
	mcp.AddTool(server, &mcp.Tool{Name: "bodysense_assessment_get", Description: "Read one user-confirmed assessment with provenance", Annotations: annotations}, func(ctx context.Context, _ *mcp.CallToolRequest, in GetInput) (*mcp.CallToolResult, localbody.Projection, error) {
		p, e := service.Assessment(ctx, in.ID)
		return nil, p, e
	})
	mcp.AddTool(server, &mcp.Tool{Name: "bodysense_training_plan_get", Description: "Read one user-confirmed training plan with provenance", Annotations: annotations}, func(ctx context.Context, _ *mcp.CallToolRequest, in GetInput) (*mcp.CallToolResult, localbody.Projection, error) {
		p, e := service.TrainingPlan(ctx, in.ID)
		return nil, p, e
	})
	// SDK handles initialize/ping, schema validation, MCP errors and EOF cleanup.
	return server.Run(ctx, &mcp.StdioTransport{})
}
func boolPtr(v bool) *bool { return &v }

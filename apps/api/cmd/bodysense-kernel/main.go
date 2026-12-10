// bodysense-kernel is an upstream stdio provider for MemoFlow's single MCP exit.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/bodysense/api/internal/localbody"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

var version = "0.1.0"

// The host spawns the sidecar with no argv and passes profile paths through
// the environment; explicit flags stay the higher-priority override.
const (
	dataDirEnv   = "MEMOFLOW_PLUGIN_DATA_DIR"
	assetsDirEnv = "MEMOFLOW_PLUGIN_ASSETS_DIR"
)

type GetInput struct {
	ID string `json:"id,omitempty" jsonschema:"Optional object ID; omitted selects latest confirmed document"`
}
type EmptyInput struct{}

type ProposalKeyInput struct {
	PlanID       string `json:"planId" jsonschema:"Confirmed training plan id"`
	PlanRevision int64  `json:"planRevision" jsonschema:"Confirmed training plan revision"`
	Operation    string `json:"operation" jsonschema:"Proposal operation, e.g. task.propose"`
}
type RecordProposalInput struct {
	PlanID         string `json:"planId" jsonschema:"Confirmed training plan id"`
	PlanRevision   int64  `json:"planRevision" jsonschema:"Confirmed training plan revision"`
	Operation      string `json:"operation" jsonschema:"Proposal operation, e.g. task.propose"`
	SourceRevision string `json:"sourceRevision" jsonschema:"Projection source reference the proposal was built from"`
	Receipt        any    `json:"receipt" jsonschema:"Host proposal receipt returned by the capability call"`
}

type ContextWriteLookupInput struct {
	ObjectType string `json:"objectType" jsonschema:"Own confirmed object type, assessment or training_plan"`
	ObjectID   string `json:"objectId" jsonschema:"Confirmed object id"`
	Operation  string `json:"operation" jsonschema:"Context write operation, e.g. context.write"`
}
type RecordContextWriteInput struct {
	ObjectType     string `json:"objectType" jsonschema:"Own confirmed object type, assessment or training_plan"`
	ObjectID       string `json:"objectId" jsonschema:"Confirmed object id"`
	DomainRevision int64  `json:"domainRevision" jsonschema:"Kernel integer revision of the confirmed object"`
	Operation      string `json:"operation" jsonschema:"Context write operation, e.g. context.write"`
	SourceRef      string `json:"sourceRef" jsonschema:"Projection source reference the write was built from"`
	HostRevision   string `json:"hostRevision" jsonschema:"Host-minted content revision returned by the capability call"`
	Receipt        any    `json:"receipt" jsonschema:"Host context document returned by the capability call"`
}

func proposalKey(planID string, revision int64, operation string) localbody.TaskProposalKey {
	return localbody.TaskProposalKey{PlanID: planID, PlanRevision: revision, Operation: operation}
}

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
	dataDir, assetsDir, err := resolvePaths(*data, *assets, os.Getenv)
	if err != nil {
		return err
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	service, err := localbody.Open(ctx, dataDir, assetsDir)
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
	mcp.AddTool(server, &mcp.Tool{Name: "bodysense_ui_profile_get", Description: "Read the local user-entered profile for the embedded UI", Annotations: annotations}, func(ctx context.Context, _ *mcp.CallToolRequest, _ EmptyInput) (*mcp.CallToolResult, localbody.Projection, error) {
		p, e := service.ReadProfile(ctx)
		return nil, p, e
	})
	mcp.AddTool(server, &mcp.Tool{Name: "bodysense_ui_profile_save", Description: "Save explicitly submitted local profile fields and baseline records", Annotations: &mcp.ToolAnnotations{ReadOnlyHint: false, DestructiveHint: boolPtr(true), OpenWorldHint: boolPtr(false)}}, func(ctx context.Context, _ *mcp.CallToolRequest, in localbody.ProfileSaveInput) (*mcp.CallToolResult, localbody.Projection, error) {
		p, e := service.SaveProfile(ctx, in)
		return nil, p, e
	})
	mcp.AddTool(server, &mcp.Tool{Name: "bodysense_ui_profile_entries", Description: "Owner UI: manage local profile identity, equipment, user statements, attachments and personal notes", Annotations: &mcp.ToolAnnotations{ReadOnlyHint: false, DestructiveHint: boolPtr(true), OpenWorldHint: boolPtr(false)}}, func(ctx context.Context, _ *mcp.CallToolRequest, in localbody.ProfileEntryInput) (*mcp.CallToolResult, localbody.ProfileEntryResult, error) {
		result, e := service.ProfileEntries(ctx, in)
		return nil, result, e
	})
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
	// The outbox is the plugin-side idempotency guard for host task proposals.
	// It is not a queue: nothing polls or retries it in the background.
	mcp.AddTool(server, &mcp.Tool{Name: "bodysense_task_proposal_get", Description: "Read the recorded task proposal receipt for one plan revision", Annotations: annotations}, func(ctx context.Context, _ *mcp.CallToolRequest, in ProposalKeyInput) (*mcp.CallToolResult, localbody.Projection, error) {
		p, e := service.TaskProposal(ctx, proposalKey(in.PlanID, in.PlanRevision, in.Operation))
		return nil, p, e
	})
	receiptAnnotations := &mcp.ToolAnnotations{ReadOnlyHint: false, DestructiveHint: boolPtr(false), IdempotentHint: true, OpenWorldHint: boolPtr(false)}
	mcp.AddTool(server, &mcp.Tool{Name: "bodysense_task_proposal_record", Description: "Record one successful host task proposal receipt; idempotent per plan revision", Annotations: receiptAnnotations}, func(ctx context.Context, _ *mcp.CallToolRequest, in RecordProposalInput) (*mcp.CallToolResult, localbody.Projection, error) {
		receipt, err := json.Marshal(in.Receipt)
		if err != nil {
			return nil, localbody.Projection{}, err
		}
		p, e := service.RecordTaskProposal(ctx, proposalKey(in.PlanID, in.PlanRevision, in.Operation), in.SourceRevision, receipt)
		return nil, p, e
	})
	// The context write outbox is the plugin-side idempotency guard for host
	// context writes. Like the task outbox it is not a queue: nothing polls or
	// retries it, and the only trigger is an explicit user confirmation.
	mcp.AddTool(server, &mcp.Tool{Name: "bodysense_context_write_get", Description: "Read the latest recorded context.write receipt for one object", Annotations: annotations}, func(ctx context.Context, _ *mcp.CallToolRequest, in ContextWriteLookupInput) (*mcp.CallToolResult, localbody.Projection, error) {
		p, e := service.ContextWrite(ctx, localbody.ContextWriteLookup{
			ObjectType: in.ObjectType, ObjectID: in.ObjectID, Operation: in.Operation,
		})
		return nil, p, e
	})
	mcp.AddTool(server, &mcp.Tool{Name: "bodysense_context_write_record", Description: "Record one successful host context.write receipt; idempotent per object revision", Annotations: receiptAnnotations}, func(ctx context.Context, _ *mcp.CallToolRequest, in RecordContextWriteInput) (*mcp.CallToolResult, localbody.Projection, error) {
		receipt, err := json.Marshal(in.Receipt)
		if err != nil {
			return nil, localbody.Projection{}, err
		}
		p, e := service.RecordContextWrite(ctx, localbody.ContextWriteKey{
			ObjectType: in.ObjectType, ObjectID: in.ObjectID,
			DomainRevision: in.DomainRevision, Operation: in.Operation,
		}, in.SourceRef, in.HostRevision, receipt)
		return nil, p, e
	})
	// SDK handles initialize/ping, schema validation, MCP errors and EOF cleanup.
	return server.Run(ctx, &mcp.StdioTransport{})
}
func boolPtr(v bool) *bool { return &v }

// resolvePaths implements flags > environment > fail-closed. It never guesses
// a directory: the host owns path resolution and one sidecar serves one profile.
func resolvePaths(dataFlag, assetsFlag string, getenv func(string) string) (string, string, error) {
	data, assets := dataFlag, assetsFlag
	if data == "" {
		data = getenv(dataDirEnv)
	}
	if assets == "" {
		assets = getenv(assetsDirEnv)
	}
	if data == "" || assets == "" {
		return "", "", fmt.Errorf("profile directories required: pass --data-dir/--assets-dir or set %s and %s", dataDirEnv, assetsDirEnv)
	}
	return data, assets, nil
}

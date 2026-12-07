package localbody

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

func openSeededProposalDB(t *testing.T) (*Service, context.Context) {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()
	s, err := Open(ctx, filepath.Join(root, "data"), filepath.Join(root, "assets"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	if _, err := s.db.ExecContext(ctx, `INSERT INTO training_plans VALUES
 ('p1','confirmed plan','{"content":{"schedule":{"mode":"frequency_only"}}}','user_confirmed','active','2026-12-01T00:00:00Z',5),
 ('draft','draft plan','{}','draft','active','2026-12-02T00:00:00Z',6)`); err != nil {
		t.Fatal(err)
	}
	return s, ctx
}

func TestTaskProposalOutboxRecordsOncePerPlanRevision(t *testing.T) {
	s, ctx := openSeededProposalDB(t)
	key := TaskProposalKey{PlanID: "p1", PlanRevision: 5, Operation: "task.propose"}

	p, err := s.TaskProposal(ctx, key)
	if err != nil || p.Status != "none" || p.Data != nil {
		t.Fatalf("empty outbox: %+v, %v", p, err)
	}

	first, err := s.RecordTaskProposal(ctx, key, "bodysense.body/training_plan/p1", json.RawMessage(`{"name":"plan"}`))
	if err != nil {
		t.Fatal(err)
	}
	if first.Status != "proposed" {
		t.Fatalf("record status: %+v", first)
	}
	receipt, ok := first.Data.(TaskProposalReceipt)
	if !ok || receipt.ID == "" || receipt.PlanRevision != 5 || receipt.Status != "proposed" {
		t.Fatalf("receipt: %#v", first.Data)
	}

	second, err := s.RecordTaskProposal(ctx, key, "bodysense.body/training_plan/p1", json.RawMessage(`{"name":"plan"}`))
	if err != nil {
		t.Fatal(err)
	}
	again, ok := second.Data.(TaskProposalReceipt)
	if !ok || again.ID != receipt.ID {
		t.Fatalf("duplicate record changed receipt: %#v", second.Data)
	}
	var count int
	if err := s.db.QueryRowContext(ctx, "SELECT count(*) FROM task_proposal_outbox").Scan(&count); err != nil || count != 1 {
		t.Fatalf("outbox rows = %d, %v", count, err)
	}
	p, err = s.TaskProposal(ctx, key)
	if err != nil || p.Status != "proposed" || p.Revision != 5 {
		t.Fatalf("proposed projection: %+v, %v", p, err)
	}
}

func TestTaskProposalOutboxFailsClosedForUnknownOrDraftRevision(t *testing.T) {
	s, ctx := openSeededProposalDB(t)
	for _, key := range []TaskProposalKey{
		{PlanID: "missing", PlanRevision: 5, Operation: "task.propose"},
		{PlanID: "p1", PlanRevision: 4, Operation: "task.propose"},
		{PlanID: "draft", PlanRevision: 6, Operation: "task.propose"},
	} {
		if _, err := s.RecordTaskProposal(ctx, key, "source", json.RawMessage(`{}`)); !errors.Is(err, ErrPlanRevisionNotFound) {
			t.Fatalf("key %+v: err = %v, want ErrPlanRevisionNotFound", key, err)
		}
	}
	key := TaskProposalKey{PlanID: "p1", PlanRevision: 5, Operation: "task.propose"}
	if _, err := s.RecordTaskProposal(ctx, key, "source", json.RawMessage(`not json`)); err == nil {
		t.Fatal("accepted invalid receipt")
	}
	if _, err := s.TaskProposal(ctx, TaskProposalKey{PlanID: "", PlanRevision: 5, Operation: "task.propose"}); err == nil {
		t.Fatal("accepted empty plan id")
	}
}

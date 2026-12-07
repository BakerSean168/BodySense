package localbody

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

func openSeededContextDB(t *testing.T) (*Service, context.Context) {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()
	s, err := Open(ctx, filepath.Join(root, "data"), filepath.Join(root, "assets"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	if _, err := s.db.ExecContext(ctx, `INSERT INTO assessments VALUES
 ('a1','confirmed summary','{}','user_confirmed','2026-12-01T00:00:00Z',5),
 ('a2','latest summary','{}','user_confirmed','2026-12-02T00:00:00Z',7),
 ('draft','draft summary','{}','draft','2026-12-03T00:00:00Z',8)`); err != nil {
		t.Fatal(err)
	}
	return s, ctx
}

func TestContextWriteOutboxRecordsOncePerObjectRevision(t *testing.T) {
	s, ctx := openSeededContextDB(t)
	lookup := ContextWriteLookup{ObjectType: "assessment", ObjectID: "a1", Operation: "context.write"}

	p, err := s.ContextWrite(ctx, lookup)
	if err != nil || p.Status != "none" || p.Data != nil {
		t.Fatalf("empty outbox: %+v, %v", p, err)
	}

	hostRevision := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	hostDocument := json.RawMessage(`{"datasetId":"bodysense.body","objectType":"assessment","objectId":"a1","layer":"daily","status":"user_confirmed","sourceRef":"assessment:a1","observedAt":"2026-12-01T00:00:00Z","revision":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","content":"confirmed summary"}`)
	first, err := s.RecordContextWrite(ctx, ContextWriteKey{
		ObjectType: "assessment", ObjectID: "a1", DomainRevision: 5, Operation: "context.write",
	}, "assessment:a1", hostRevision, hostDocument)
	if err != nil {
		t.Fatal(err)
	}
	if first.Status != "written" || first.Revision != 5 {
		t.Fatalf("record status: %+v", first)
	}
	receipt, ok := first.Data.(ContextWriteReceipt)
	if !ok || receipt.ID == "" || receipt.DomainRevision != 5 || receipt.HostRevision != hostRevision || receipt.Status != "written" {
		t.Fatalf("receipt: %#v", first.Data)
	}

	second, err := s.RecordContextWrite(ctx, ContextWriteKey{
		ObjectType: "assessment", ObjectID: "a1", DomainRevision: 5, Operation: "context.write",
	}, "assessment:a1", "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", hostDocument)
	if err != nil {
		t.Fatal(err)
	}
	again, ok := second.Data.(ContextWriteReceipt)
	if !ok || again.ID != receipt.ID || again.HostRevision != hostRevision {
		t.Fatalf("duplicate record changed receipt: %#v", second.Data)
	}
	var count int
	if err := s.db.QueryRowContext(ctx, "SELECT count(*) FROM context_write_outbox").Scan(&count); err != nil || count != 1 {
		t.Fatalf("outbox rows = %d, %v", count, err)
	}

	p, err = s.ContextWrite(ctx, lookup)
	if err != nil || p.Status != "written" || p.Revision != 5 {
		t.Fatalf("written projection: %+v, %v", p, err)
	}

	// A domain revision advance is a new receipt slot; the latest lookup then
	// exposes the older host revision for the update write.
	if _, err := s.db.ExecContext(ctx,
		`UPDATE assessments SET summary='new summary', observed_at='2026-12-02T00:00:00Z', revision=6 WHERE id='a1'`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RecordContextWrite(ctx, ContextWriteKey{
		ObjectType: "assessment", ObjectID: "a1", DomainRevision: 6, Operation: "context.write",
	}, "assessment:a1", "abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd", hostDocument); err != nil {
		t.Fatal(err)
	}
	p, err = s.ContextWrite(ctx, lookup)
	if err != nil {
		t.Fatal(err)
	}
	latest, ok := p.Data.(ContextWriteReceipt)
	if !ok || latest.DomainRevision != 6 || latest.HostRevision != "abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd" {
		t.Fatalf("latest receipt: %#v", p.Data)
	}
	if err := s.db.QueryRowContext(ctx, "SELECT count(*) FROM context_write_outbox").Scan(&count); err != nil || count != 2 {
		t.Fatalf("outbox rows after revision advance = %d, %v", count, err)
	}
}

func TestContextWriteOutboxFailsClosedForUnknownOrDraftRevision(t *testing.T) {
	s, ctx := openSeededContextDB(t)
	for _, key := range []ContextWriteKey{
		{ObjectType: "assessment", ObjectID: "missing", DomainRevision: 5, Operation: "context.write"},
		{ObjectType: "assessment", ObjectID: "a1", DomainRevision: 4, Operation: "context.write"},
		{ObjectType: "assessment", ObjectID: "draft", DomainRevision: 8, Operation: "context.write"},
	} {
		if _, err := s.RecordContextWrite(ctx, key, "assessment:x", "abc", json.RawMessage(`{}`)); !errors.Is(err, ErrConfirmedRevisionNotFound) {
			t.Fatalf("key %+v: err = %v, want ErrConfirmedRevisionNotFound", key, err)
		}
	}
	key := ContextWriteKey{ObjectType: "assessment", ObjectID: "a1", DomainRevision: 5, Operation: "context.write"}
	for _, bad := range []struct {
		source, host string
		receipt      string
	}{
		{"", "abc", `{}`},
		{"assessment:a1", "", `{}`},
		{"assessment:a1", "abc", `not json`},
		{"assessment:a1", "abc", `null`},
	} {
		if _, err := s.RecordContextWrite(ctx, key, bad.source, bad.host, json.RawMessage(bad.receipt)); err == nil {
			t.Fatalf("accepted invalid receipt %+v", bad)
		}
	}
	if _, err := s.ContextWrite(ctx, ContextWriteLookup{ObjectType: "metric", ObjectID: "a1", Operation: "context.write"}); err == nil {
		t.Fatal("accepted metric context write lookup")
	}
	if _, err := s.ContextWrite(ctx, ContextWriteLookup{ObjectType: "assessment", ObjectID: "", Operation: "context.write"}); err == nil {
		t.Fatal("accepted empty object id")
	}
}

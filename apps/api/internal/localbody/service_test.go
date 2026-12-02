package localbody

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestConfirmedReadBoundaryAndProfileIsolation(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	data := filepath.Join(root, "profile-a", "data")
	assets := filepath.Join(root, "profile-a", "assets")
	s, err := Open(ctx, data, assets)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	p, err := s.BodySummary(ctx)
	if err != nil || p.Status != "empty" || p.Revision != 0 {
		t.Fatalf("empty projection: %+v, %v", p, err)
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO sessions VALUES ('s','missing','{}','active',1)`); err == nil {
		t.Fatal("session accepted without a plan")
	}
	// Seed synthetic data inside the owner package, never by exposing SQL to UI/MCP.
	_, err = s.db.ExecContext(ctx, `INSERT INTO assessments VALUES
 ('draft','not publishable','{}','draft','2026-12-03T00:00:00Z',2),
 ('confirmed','confirmed summary','{}','user_confirmed','2026-12-02T00:00:00Z',1)`)
	if err != nil {
		t.Fatal(err)
	}
	p, err = s.Assessment(ctx, "")
	if err != nil || p.Status != "user_confirmed" || p.Revision != 1 {
		t.Fatalf("confirmed projection: %+v, %v", p, err)
	}
	p, err = s.Assessment(ctx, "draft")
	if err != nil || p.Status != "not_found" || p.Data != nil {
		t.Fatalf("draft leaked: %+v, %v", p, err)
	}
	p, err = s.Assessment(ctx, "' OR 1=1 --")
	if err != nil || p.Status != "not_found" {
		t.Fatalf("unsafe query: %+v, %v", p, err)
	}
	summary, err := s.PrepareContextSummary(ctx, "assessment", "confirmed", "digest")
	if err != nil || summary.Summary != "confirmed summary" || summary.Revision != 1 || summary.DatasetID != "bodysense.body" {
		t.Fatalf("summary boundary: %+v, %v", summary, err)
	}
	for _, invalid := range [][3]string{{"assessment", "draft", "daily"}, {"metric", "confirmed", "daily"}, {"assessment", "confirmed", "other"}} {
		if _, err := s.PrepareContextSummary(ctx, invalid[0], invalid[1], invalid[2]); err == nil {
			t.Fatalf("accepted invalid context scope %v", invalid)
		}
	}
	other, err := Open(ctx, filepath.Join(root, "profile-b", "data"), filepath.Join(root, "profile-b", "assets"))
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	p, err = other.Assessment(ctx, "confirmed")
	if err != nil || p.Status != "not_found" {
		t.Fatalf("profile data leaked: %+v, %v", p, err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, data, assets)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	p, err = reopened.Assessment(ctx, "confirmed")
	if err != nil || p.Revision != 1 {
		t.Fatalf("reopen lost document: %+v, %v", p, err)
	}
	var count int
	if err := reopened.db.QueryRowContext(ctx, "SELECT count(*) FROM assessments").Scan(&count); err != nil || count != 2 {
		t.Fatalf("reads changed rows: %d, %v", count, err)
	}
}
func TestRejectUntrustedDatabasePaths(t *testing.T) {
	ctx := context.Background()
	if s, err := Open(ctx, "relative", t.TempDir()); err == nil {
		s.Close()
		t.Fatal("accepted relative path")
	}
	root := t.TempDir()
	target := filepath.Join(root, "other.sqlite")
	if err := os.WriteFile(target, []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	data := filepath.Join(root, "data")
	if err := os.Mkdir(data, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(data, "body.sqlite")); err != nil {
		t.Skip(err)
	}
	if s, err := Open(ctx, data, filepath.Join(root, "assets")); err == nil {
		s.Close()
		t.Fatal("accepted database symlink")
	}
}

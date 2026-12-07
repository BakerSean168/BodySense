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
func TestAssetsAvailableRequiresCompleteStagedAtlas(t *testing.T) {
	ctx := context.Background()
	// The staged paths mirror the package subtree, so verify against the real
	// shipped atlas instead of a synthetic file.
	source := filepath.Join("..", "..", "..", "web", "public", "anatomy")
	const (
		glbName  = "z-anatomy-muscles-v1.glb"
		attrName = "z-anatomy-muscles-v1.ATTRIBUTION.txt"
	)
	readSource := func(t *testing.T, name string) []byte {
		t.Helper()
		b, err := os.ReadFile(filepath.Join(source, name))
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	stage := func(t *testing.T, assets string, names ...string) {
		t.Helper()
		dir := filepath.Join(assets, "anatomy")
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		for _, name := range names {
			if err := os.WriteFile(filepath.Join(dir, name), readSource(t, name), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	newService := func(t *testing.T) (*Service, string) {
		t.Helper()
		root := t.TempDir()
		assets := filepath.Join(root, "assets")
		s, err := Open(ctx, filepath.Join(root, "data"), assets)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = s.Close() })
		return s, assets
	}
	summaryFlag := func(t *testing.T, s *Service) bool {
		t.Helper()
		p, err := s.BodySummary(ctx)
		if err != nil {
			t.Fatal(err)
		}
		data, ok := p.Data.(map[string]any)
		if !ok {
			t.Fatalf("unexpected summary data %T", p.Data)
		}
		flag, ok := data["assetsAvailable"].(bool)
		if !ok {
			t.Fatalf("assetsAvailable is not a boolean: %#v", data["assetsAvailable"])
		}
		return flag
	}

	t.Run("empty assets directory", func(t *testing.T) {
		s, _ := newService(t)
		if summaryFlag(t, s) {
			t.Fatal("empty assets directory reported available")
		}
	})
	t.Run("complete atlas", func(t *testing.T) {
		s, assets := newService(t)
		stage(t, assets, glbName, attrName)
		if !summaryFlag(t, s) {
			t.Fatal("complete staged atlas reported unavailable")
		}
	})
	t.Run("staged after open is visible without caching", func(t *testing.T) {
		s, assets := newService(t)
		if summaryFlag(t, s) {
			t.Fatal("reported available before staging")
		}
		stage(t, assets, glbName, attrName)
		if !summaryFlag(t, s) {
			t.Fatal("assets staged after open were not picked up")
		}
	})
	t.Run("missing glb", func(t *testing.T) {
		s, assets := newService(t)
		stage(t, assets, attrName)
		if summaryFlag(t, s) {
			t.Fatal("attribution without glb reported available")
		}
	})
	t.Run("corrupt glb header", func(t *testing.T) {
		s, assets := newService(t)
		stage(t, assets, glbName, attrName)
		glb := filepath.Join(assets, "anatomy", glbName)
		if err := os.WriteFile(glb, []byte("nope"), 0600); err != nil {
			t.Fatal(err)
		}
		if summaryFlag(t, s) {
			t.Fatal("glb without the magic reported available")
		}
	})
	t.Run("missing attribution", func(t *testing.T) {
		s, assets := newService(t)
		stage(t, assets, glbName)
		if summaryFlag(t, s) {
			t.Fatal("glb without attribution reported available")
		}
	})
	t.Run("symlinked glb", func(t *testing.T) {
		s, assets := newService(t)
		stage(t, assets, attrName)
		target := filepath.Join(t.TempDir(), glbName)
		if err := os.WriteFile(target, readSource(t, glbName), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, filepath.Join(assets, "anatomy", glbName)); err != nil {
			t.Skip(err)
		}
		if summaryFlag(t, s) {
			t.Fatal("symlinked glb reported available")
		}
	})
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

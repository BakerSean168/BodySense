package localbody

import (
	"context"
	"path/filepath"
	"testing"
)

func TestLocalProfileFirstUseEditPersistenceAndIsolation(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	data := filepath.Join(root, "a", "data")
	assets := filepath.Join(root, "a", "assets")
	s, err := Open(ctx, data, assets)
	if err != nil {
		t.Fatal(err)
	}
	snap, err := s.ReadProfile(ctx)
	if err != nil || snap.Revision != 0 || (snap.Data.(ProfileSnapshot).Profile != nil || snap.Data.(ProfileSnapshot).Initialized) {
		t.Fatalf("initial profile: %+v %v", snap, err)
	}
	if _, err = s.db.ExecContext(ctx, `INSERT INTO facts VALUES ('unrelated','{"label":"其他记录","text":"existing"}','user_confirmed','2026-01-01',5)`); err != nil {
		t.Fatal(err)
	}
	p := PersonalProfile{Nickname: "fixture", BirthDate: "2000-01-01", HeightCm: 170, WeightKg: 60, Activity: "fixture activity", Sleep: "fixture sleep"}
	snap, err = s.SaveProfile(ctx, ProfileSaveInput{0, p})
	if err != nil {
		t.Fatal(err)
	}
	d := snap.Data.(ProfileSnapshot)
	if !d.Initialized || snap.Revision != 6 || d.Profile.Nickname != "fixture" || d.RecordCount != 5 || d.HabitCount != 2 {
		t.Fatalf("saved profile: %+v", snap)
	}
	if _, err = s.SaveProfile(ctx, ProfileSaveInput{0, p}); err == nil {
		t.Fatal("stale update accepted")
	}
	bad := p
	bad.HeightCm = 1000
	if _, err = s.SaveProfile(ctx, ProfileSaveInput{6, bad}); err == nil {
		t.Fatal("invalid measurement accepted")
	}
	p.WeightKg = 61
	p.Sleep = ""
	snap, err = s.SaveProfile(ctx, ProfileSaveInput{6, p})
	if err != nil {
		t.Fatal(err)
	}
	if snap.Data.(ProfileSnapshot).RecordCount != 4 || snap.Data.(ProfileSnapshot).HabitCount != 1 {
		t.Fatalf("duplicated or missing records: %+v", snap)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(ctx, data, assets)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	snap, err = s.ReadProfile(ctx)
	if err != nil || !snap.Data.(ProfileSnapshot).Initialized || snap.Data.(ProfileSnapshot).Profile.WeightKg != 61 || snap.Revision != 7 {
		t.Fatalf("reopen: %+v %v", snap, err)
	}
	other, err := Open(ctx, filepath.Join(root, "b", "data"), filepath.Join(root, "b", "assets"))
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	snap, err = other.ReadProfile(ctx)
	if err != nil || (snap.Data.(ProfileSnapshot).Profile != nil || snap.Data.(ProfileSnapshot).Initialized) || snap.Data.(ProfileSnapshot).RecordCount != 0 {
		t.Fatalf("cross-profile leak: %+v %v", snap, err)
	}
}

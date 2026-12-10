package localbody

import (
	"context"
	"path/filepath"
	"testing"
)

func TestOwnerUIEquipmentAndRecordsPersistAndIsolate(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	data, assets := filepath.Join(root, "a", "data"), filepath.Join(root, "a", "assets")
	s, e := Open(ctx, data, assets)
	if e != nil {
		t.Fatal(e)
	}
	call := func(in ProfileEntryInput) ProfileEntryResult {
		t.Helper()
		r, e := s.ProfileEntries(ctx, in)
		if e != nil {
			t.Fatal(e)
		}
		return r
	}
	reject := func(in ProfileEntryInput) {
		t.Helper()
		if _, e := s.ProfileEntries(ctx, in); e == nil {
			t.Fatalf("accepted invalid %s", in.Operation)
		}
	}
	list := ProfileEntryInput{Operation: "equipment.list"}
	if len(*call(list).Items) != 0 {
		t.Fatal("unexpected equipment")
	}
	notes := "light resistance"
	create := ProfileEntryInput{Operation: "equipment.create", IdempotencyKey: "test-create", DisplayName: "band", Notes: &notes, AccessKind: "owned", Availability: "available"}
	a := call(create).Asset
	if a == nil || a.DisplayName != "band" || a.Revision < 1 || a.Notes == nil || *a.Notes != notes {
		t.Fatalf("bad create: %+v", a)
	}
	if call(create).Asset.ID != a.ID || len(*call(list).Items) != 1 {
		t.Fatal("duplicate on retry")
	}
	bad := create
	bad.DisplayName = "changed"
	reject(bad)
	bad = create
	bad.IdempotencyKey = "other"
	reject(bad)
	update := ProfileEntryInput{Operation: "equipment.update", ID: a.ID, ExpectedRevision: a.Revision, DisplayName: a.DisplayName, Notes: a.Notes, AccessKind: a.AccessKind, Availability: "unavailable"}
	b := call(update).Asset
	if b.Availability != "unavailable" || b.Revision <= a.Revision {
		t.Fatal("toggle not persisted")
	}
	reject(update)
	record := ProfileEntryInput{Operation: "record.add", IdempotencyKey: "record", Kind: "lifestyle", Statement: "walk daily", Occurrence: "yesterday evening"}
	r := call(record).Profile.Data.(ProfileSnapshot)
	if r.HabitCount != 1 || r.RecordCount != 1 || r.Records[0].Occurrence != record.Occurrence || r.EquipmentCount != 1 {
		t.Fatalf("bad projection: %+v", r)
	}
	if call(record).Profile.Data.(ProfileSnapshot).RecordCount != 1 {
		t.Fatal("duplicate record")
	}
	bad = record
	bad.Statement = "different"
	reject(bad)
	bad = record
	bad.Kind = "diagnosis"
	reject(bad)
	if e = s.Close(); e != nil {
		t.Fatal(e)
	}
	s, e = Open(ctx, data, assets)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	if items := *call(list).Items; len(items) != 1 || items[0].Availability != "unavailable" {
		t.Fatalf("reopen inventory: %+v", items)
	}
	if r, e := s.ReadProfile(ctx); e != nil || r.Data.(ProfileSnapshot).HabitCount != 1 {
		t.Fatal("record not persisted", e)
	}
	update.ExpectedRevision = b.Revision
	update.Availability = "retired"
	retired := call(update).Asset
	if len(*call(list).Items) != 0 {
		t.Fatal("retired asset still active")
	}
	update.ExpectedRevision = retired.Revision
	update.Availability = "available"
	reject(update)
	if r, e := s.ReadProfile(ctx); e != nil || r.Data.(ProfileSnapshot).EquipmentCount != 0 {
		t.Fatal("wrong retired count", e)
	}
	other, e := Open(ctx, filepath.Join(root, "b", "data"), filepath.Join(root, "b", "assets"))
	if e != nil {
		t.Fatal(e)
	}
	defer other.Close()
	if r, e := other.ReadProfile(ctx); e != nil || r.Data.(ProfileSnapshot).RecordCount != 0 || r.Data.(ProfileSnapshot).EquipmentCount != 0 {
		t.Fatal("cross-profile leak", e)
	}
}

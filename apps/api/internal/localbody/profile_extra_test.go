package localbody

import (
	"context"
	"encoding/base64"
	"path/filepath"
	"testing"
)

func TestLocalIdentityQuestionnaireAndOwnedCRUD(t *testing.T) {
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
			t.Fatalf("unexpected success: %s", in.Operation)
		}
	}
	identity := call(ProfileEntryInput{Operation: "identity.save", Identity: &LocalIdentityInput{Gender: "male", BirthDate: "2000-01-01", TimeZone: "Asia/Shanghai", UnitPreference: "metric"}}).Profile
	if identity.Data.(ProfileSnapshot).Initialized {
		t.Fatal("identity save initialized questionnaire")
	}
	p := *identity.Data.(ProfileSnapshot).Profile
	p.HeightCm = 170
	p.WeightKg = 60
	p.Substances = "none"
	p.DiscomfortAreas = []string{"neck"}
	complete, e := s.SaveProfile(ctx, ProfileSaveInput{identity.Revision, p})
	if e != nil || !complete.Data.(ProfileSnapshot).Initialized {
		t.Fatal("questionnaire not complete", e)
	}
	if complete.Data.(ProfileSnapshot).RecordCount != 3 {
		t.Fatal("missing baseline records")
	}
	record := call(ProfileEntryInput{Operation: "record.add", Kind: "symptom", Statement: "first", IdempotencyKey: "statement"}).Profile.Data.(ProfileSnapshot)
	var row ProfileRecord
	for _, r := range record.Records {
		if r.Editable {
			row = r
			break
		}
	}
	if !row.Editable || row.Revision == 0 {
		t.Fatal("missing record permission/revision")
	}
	update := ProfileEntryInput{Operation: "record.update", ID: row.ID, ExpectedRevision: row.Revision, Statement: "corrected", Occurrence: "yesterday"}
	result := call(update).Profile.Data.(ProfileSnapshot)
	var changed ProfileRecord
	for _, r := range result.Records {
		if r.ID == row.ID {
			changed = r
		}
	}
	if changed.Text != "corrected" || changed.Occurrence != "yesterday" || changed.Revision <= row.Revision {
		t.Fatal("missing record correction")
	}
	reject(update)
	reject(ProfileEntryInput{Operation: "record.delete", ID: "profile-baseline:substances", ExpectedRevision: complete.Revision})
	call(ProfileEntryInput{Operation: "record.delete", ID: row.ID, ExpectedRevision: changed.Revision})
	// Small real PNG, plus a minimal PDF header for storage (not parsing).
	png := "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII="
	add := ProfileEntryInput{Operation: "attachment.add", Category: "media", FileName: "photo.png", MimeType: "image/png", ContentBase64: png, IdempotencyKey: "image"}
	a := call(add).Attachment
	if a == nil || a.AnalysisStatus != "not_requested" || call(add).Attachment.ID != a.ID {
		t.Fatal("attachment save/retry")
	}
	if got := call(ProfileEntryInput{Operation: "attachment.get", ID: a.ID}).ContentBase64; got != png {
		t.Fatal("attachment bytes changed")
	}
	bad := add
	bad.MimeType = "image/svg+xml"
	reject(bad)
	bad = add
	bad.FileName = "../escape"
	reject(bad)
	pdf := ProfileEntryInput{Operation: "attachment.add", Category: "reports", FileName: "report.pdf", MimeType: "application/pdf", ContentBase64: base64.StdEncoding.EncodeToString([]byte("%PDF-1.7\n")), IdempotencyKey: "report"}
	report := call(pdf).Attachment
	if report.OcrStatus != "not_requested" {
		t.Fatal("fake OCR state")
	}
	for _, kind := range []string{"memory", "hypothesis", "episode"} {
		in := ProfileEntryInput{Operation: "note.add", Kind: kind, Statement: "personal note", IdempotencyKey: kind}
		call(in)
		call(in)
		list := call(ProfileEntryInput{Operation: "note.list", Kind: kind})
		if len(*list.Notes) != 1 {
			t.Fatal("duplicate note")
		}
		n := (*list.Notes)[0]
		u := ProfileEntryInput{Operation: "note.update", Kind: kind, ID: n.ID, ExpectedRevision: n.Revision, Statement: "edited"}
		call(u)
		reject(u)
	}
	if e = s.Close(); e != nil {
		t.Fatal(e)
	}
	s, e = Open(ctx, data, assets)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	again, e := s.ReadProfile(ctx)
	if e != nil || !again.Data.(ProfileSnapshot).Initialized || again.Data.(ProfileSnapshot).Profile.TimeZone != "Asia/Shanghai" {
		t.Fatal("profile persistence", e)
	}
	if len(*call(ProfileEntryInput{Operation: "attachment.list", Category: "media"}).Attachments) != 1 {
		t.Fatal("attachment persistence")
	}
	if notes := *call(ProfileEntryInput{Operation: "note.list", Kind: "memory"}).Notes; len(notes) != 1 || notes[0].Content != "edited" {
		t.Fatal("note persistence")
	} else {
		call(ProfileEntryInput{Operation: "note.delete", Kind: "memory", ID: notes[0].ID, ExpectedRevision: notes[0].Revision})
	}
	call(ProfileEntryInput{Operation: "attachment.delete", ID: a.ID, ExpectedRevision: a.Revision})
	reject(ProfileEntryInput{Operation: "attachment.get", ID: a.ID})
	other, e := Open(ctx, filepath.Join(root, "b", "data"), filepath.Join(root, "b", "assets"))
	if e != nil {
		t.Fatal(e)
	}
	defer other.Close()
	if r, e := other.ProfileEntries(ctx, ProfileEntryInput{Operation: "attachment.list", Category: "reports"}); e != nil || len(*r.Attachments) != 0 {
		t.Fatal("cross-profile attachments")
	}
	if r, e := other.ProfileEntries(ctx, ProfileEntryInput{Operation: "note.list", Kind: "hypothesis"}); e != nil || len(*r.Notes) != 0 {
		t.Fatal("cross-profile notes")
	}
}

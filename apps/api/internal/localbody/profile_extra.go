package localbody

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

type LocalIdentityInput struct {
	Gender         string `json:"gender,omitempty"`
	BirthDate      string `json:"birthDate,omitempty"`
	TimeZone       string `json:"timeZone,omitempty"`
	UnitPreference string `json:"unitPreference,omitempty"`
}

func (s *Service) saveIdentity(ctx context.Context, in ProfileEntryInput) (ProfileEntryResult, error) {
	if in.Identity == nil {
		return ProfileEntryResult{}, errors.New("IDENTITY_REQUIRED")
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	defer tx.Rollback()
	var old int64
	var raw string
	var p PersonalProfile
	e = tx.QueryRowContext(ctx, "SELECT payload,revision FROM personal_profile WHERE id=1").Scan(&raw, &old)
	if e == nil {
		if e = json.Unmarshal([]byte(raw), &p); e != nil {
			return ProfileEntryResult{}, e
		}
	} else if !errors.Is(e, sql.ErrNoRows) {
		return ProfileEntryResult{}, e
	}
	if old != in.ExpectedRevision {
		return ProfileEntryResult{}, errors.New("PROFILE_REVISION_CONFLICT")
	}
	p.Gender = in.Identity.Gender
	p.BirthDate = in.Identity.BirthDate
	p.TimeZone = in.Identity.TimeZone
	p.UnitPreference = in.Identity.UnitPreference
	if e = trimProfile(&p); e != nil {
		return ProfileEntryResult{}, e
	}
	b, e := json.Marshal(p)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	rev, e := nextEntryRevision(ctx, tx)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	if _, e = tx.ExecContext(ctx, "INSERT INTO personal_profile VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,revision=excluded.revision,updated_at=excluded.updated_at", string(b), rev, time.Now().UTC().Format(time.RFC3339Nano)); e != nil {
		return ProfileEntryResult{}, e
	}
	if _, e = tx.ExecContext(ctx, "INSERT OR IGNORE INTO personal_profile_state VALUES(1,0)"); e != nil {
		return ProfileEntryResult{}, e
	}
	if e = tx.Commit(); e != nil {
		return ProfileEntryResult{}, e
	}
	out, e := s.ReadProfile(ctx)
	return ProfileEntryResult{Profile: &out}, e
}
func (s *Service) changeRecord(ctx context.Context, in ProfileEntryInput) (ProfileEntryResult, error) {
	// Only explicit local user entries are mutable. Baseline and other sources
	// stay under their respective owners; never silently rewrite clinical evidence.
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	defer tx.Rollback()
	var raw string
	var old int64
	if e = tx.QueryRowContext(ctx, "SELECT payload,revision FROM facts WHERE id=? AND json_extract(payload,'$.source')='local-user-entry'", in.ID).Scan(&raw, &old); e != nil {
		return ProfileEntryResult{}, e
	}
	if old != in.ExpectedRevision {
		return ProfileEntryResult{}, errors.New("RECORD_REVISION_CONFLICT")
	}
	if in.Operation == "record.delete" {
		_, e = tx.ExecContext(ctx, "DELETE FROM facts WHERE id=? AND revision=?", in.ID, old)
	} else {
		in.Statement = strings.TrimSpace(in.Statement)
		in.Occurrence = strings.TrimSpace(in.Occurrence)
		if in.Statement == "" || utf8.RuneCountInString(in.Statement) > 2000 || utf8.RuneCountInString(in.Occurrence) > 500 {
			return ProfileEntryResult{}, errors.New("INVALID_RECORD")
		}
		var payload map[string]any
		if e = json.Unmarshal([]byte(raw), &payload); e != nil {
			return ProfileEntryResult{}, e
		}
		payload["text"] = in.Statement
		payload["occurrence"] = in.Occurrence
		b, _ := json.Marshal(payload)
		rev, err := nextEntryRevision(ctx, tx)
		if err != nil {
			return ProfileEntryResult{}, err
		}
		_, e = tx.ExecContext(ctx, "UPDATE facts SET payload=?,revision=? WHERE id=? AND revision=?", string(b), rev, in.ID, old)
	}
	if e != nil {
		return ProfileEntryResult{}, e
	}
	if e = tx.Commit(); e != nil {
		return ProfileEntryResult{}, e
	}
	out, e := s.ReadProfile(ctx)
	return ProfileEntryResult{Profile: &out}, e
}

const maxAttachmentBytes = 4 * 1024 * 1024

type LocalAttachment struct {
	ID             string `json:"id"`
	FileType       string `json:"file_type"`
	Name           string `json:"original_name"`
	Mime           string `json:"mime_type"`
	Size           int    `json:"file_size"`
	CreatedAt      string `json:"created_at"`
	Revision       int64  `json:"revision"`
	OcrStatus      string `json:"ocr_status"`
	AnalysisStatus string `json:"analysis_status"`
}
type rowScanner interface{ Scan(...any) error }

func scanAttachment(row rowScanner) (LocalAttachment, error) {
	var a LocalAttachment
	var category string
	e := row.Scan(&a.ID, &category, &a.Name, &a.Mime, &a.Size, &a.CreatedAt, &a.Revision)
	if category == "reports" {
		a.FileType = "report"
	} else {
		a.FileType = "consultation_photo"
	}
	a.OcrStatus = "not_requested"
	a.AnalysisStatus = "not_requested"
	return a, e
}

const attachmentFields = "id,category,name,mime,length(content),created_at,revision"

func validAttachment(category, mime string, b []byte) bool {
	if category != "reports" && category != "media" {
		return false
	}
	switch mime {
	case "application/pdf":
		return category == "reports" && bytes.HasPrefix(b, []byte("%PDF-"))
	case "image/png":
		return bytes.HasPrefix(b, []byte{137, 80, 78, 71, 13, 10, 26, 10})
	case "image/jpeg":
		return bytes.HasPrefix(b, []byte{255, 216, 255})
	case "image/webp":
		return len(b) > 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP"
	case "image/gif":
		return bytes.HasPrefix(b, []byte("GIF87a")) || bytes.HasPrefix(b, []byte("GIF89a"))
	default:
		return false
	}
}
func (s *Service) attachmentOperation(ctx context.Context, in ProfileEntryInput) (ProfileEntryResult, error) {
	if in.Operation == "attachment.list" {
		if in.Category != "media" && in.Category != "reports" {
			return ProfileEntryResult{}, errors.New("INVALID_CATEGORY")
		}
		rows, e := s.db.QueryContext(ctx, "SELECT "+attachmentFields+" FROM profile_attachments WHERE category=? ORDER BY created_at DESC,id", in.Category)
		if e != nil {
			return ProfileEntryResult{}, e
		}
		defer rows.Close()
		items := []LocalAttachment{}
		for rows.Next() {
			a, e := scanAttachment(rows)
			if e != nil {
				return ProfileEntryResult{}, e
			}
			items = append(items, a)
		}
		return ProfileEntryResult{Attachments: &items}, rows.Err()
	}
	if in.Operation == "attachment.get" {
		var b []byte
		if e := s.db.QueryRowContext(ctx, "SELECT content FROM profile_attachments WHERE id=?", in.ID).Scan(&b); e != nil {
			return ProfileEntryResult{}, e
		}
		return ProfileEntryResult{ContentBase64: base64.StdEncoding.EncodeToString(b)}, nil
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	defer tx.Rollback()
	if in.Operation == "attachment.delete" {
		r, e := tx.ExecContext(ctx, "DELETE FROM profile_attachments WHERE id=? AND revision=?", in.ID, in.ExpectedRevision)
		if e != nil {
			return ProfileEntryResult{}, e
		}
		n, _ := r.RowsAffected()
		if n != 1 {
			return ProfileEntryResult{}, errors.New("ATTACHMENT_REVISION_CONFLICT")
		}
		return ProfileEntryResult{}, tx.Commit()
	}
	in.FileName = strings.TrimSpace(in.FileName)
	if in.FileName == "" || utf8.RuneCountInString(in.FileName) > 240 || strings.ContainsAny(in.FileName, "/\\\x00") || len(in.ContentBase64) > base64.StdEncoding.EncodedLen(maxAttachmentBytes) {
		return ProfileEntryResult{}, errors.New("INVALID_ATTACHMENT")
	}
	b, e := base64.StdEncoding.DecodeString(in.ContentBase64)
	if e != nil || len(b) == 0 || len(b) > maxAttachmentBytes || !validAttachment(in.Category, in.MimeType, b) {
		return ProfileEntryResult{}, errors.New("INVALID_ATTACHMENT")
	}
	id, e := entryID(in.Operation, in.IdempotencyKey)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	old, e := scanAttachment(tx.QueryRowContext(ctx, "SELECT "+attachmentFields+" FROM profile_attachments WHERE id=?", id))
	if e == nil {
		var prior string
		if err := tx.QueryRowContext(ctx, "SELECT request_hash FROM profile_entry_requests WHERE id=?", id).Scan(&prior); err != nil || prior != requestDigest(in) {
			return ProfileEntryResult{}, errors.New("IDEMPOTENCY_CONFLICT")
		}
		return ProfileEntryResult{Attachment: &old}, nil
	}
	if !errors.Is(e, sql.ErrNoRows) {
		return ProfileEntryResult{}, e
	}
	var count int
	var total int64
	if e = tx.QueryRowContext(ctx, "SELECT count(*),coalesce(sum(length(content)),0) FROM profile_attachments").Scan(&count, &total); e != nil {
		return ProfileEntryResult{}, e
	}
	if count >= 200 || total+int64(len(b)) > 128*1024*1024 {
		return ProfileEntryResult{}, errors.New("ATTACHMENT_LIMIT")
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, e = tx.ExecContext(ctx, "INSERT INTO profile_attachments VALUES(?,?,?,?,?,?,1)", id, in.Category, in.FileName, in.MimeType, b, now); e != nil {
		return ProfileEntryResult{}, e
	}
	if _, e = tx.ExecContext(ctx, "INSERT INTO profile_entry_requests VALUES(?,?)", id, requestDigest(in)); e != nil {
		return ProfileEntryResult{}, e
	}
	a, e := scanAttachment(tx.QueryRowContext(ctx, "SELECT "+attachmentFields+" FROM profile_attachments WHERE id=?", id))
	if e != nil {
		return ProfileEntryResult{}, e
	}
	if e = tx.Commit(); e != nil {
		return ProfileEntryResult{}, e
	}
	return ProfileEntryResult{Attachment: &a}, nil
}

type LocalNote struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Content   string `json:"content"`
	CreatedAt string `json:"createdAt"`
	Revision  int64  `json:"revision"`
}

func (s *Service) noteOperation(ctx context.Context, in ProfileEntryInput) (ProfileEntryResult, error) {
	if in.Kind != "memory" && in.Kind != "hypothesis" && in.Kind != "episode" {
		return ProfileEntryResult{}, errors.New("INVALID_NOTE_KIND")
	}
	if in.Operation == "note.list" {
		rows, e := s.db.QueryContext(ctx, "SELECT id,kind,content,created_at,revision FROM profile_notes WHERE kind=? ORDER BY created_at DESC,id", in.Kind)
		if e != nil {
			return ProfileEntryResult{}, e
		}
		defer rows.Close()
		items := []LocalNote{}
		for rows.Next() {
			var n LocalNote
			if e = rows.Scan(&n.ID, &n.Kind, &n.Content, &n.CreatedAt, &n.Revision); e != nil {
				return ProfileEntryResult{}, e
			}
			items = append(items, n)
		}
		return ProfileEntryResult{Notes: &items}, rows.Err()
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	defer tx.Rollback()
	if in.Operation != "note.delete" {
		in.Statement = strings.TrimSpace(in.Statement)
		if in.Statement == "" || utf8.RuneCountInString(in.Statement) > 2000 {
			return ProfileEntryResult{}, errors.New("INVALID_NOTE")
		}
	}
	if in.Operation == "note.add" {
		id, e := entryID(in.Operation, in.IdempotencyKey)
		if e != nil {
			return ProfileEntryResult{}, e
		}
		var prior string
		e = tx.QueryRowContext(ctx, "SELECT request_hash FROM profile_entry_requests WHERE id=?", id).Scan(&prior)
		if e == nil {
			if prior != requestDigest(in) {
				return ProfileEntryResult{}, errors.New("IDEMPOTENCY_CONFLICT")
			}
			return ProfileEntryResult{}, nil
		}
		if !errors.Is(e, sql.ErrNoRows) {
			return ProfileEntryResult{}, e
		}
		var count int
		if e = tx.QueryRowContext(ctx, "SELECT count(*) FROM profile_notes").Scan(&count); e != nil {
			return ProfileEntryResult{}, e
		}
		if count >= 500 {
			return ProfileEntryResult{}, errors.New("NOTE_LIMIT")
		}
		if _, e = tx.ExecContext(ctx, "INSERT INTO profile_notes VALUES(?,?,?,?,1)", id, in.Kind, in.Statement, time.Now().UTC().Format(time.RFC3339Nano)); e != nil {
			return ProfileEntryResult{}, e
		}
		if _, e = tx.ExecContext(ctx, "INSERT INTO profile_entry_requests VALUES(?,?)", id, requestDigest(in)); e != nil {
			return ProfileEntryResult{}, e
		}
	} else {
		if _, e = uuid.Parse(in.ID); e != nil {
			return ProfileEntryResult{}, errors.New("INVALID_NOTE_ID")
		}
		var r sql.Result
		if in.Operation == "note.update" {
			r, e = tx.ExecContext(ctx, "UPDATE profile_notes SET content=?,revision=revision+1 WHERE id=? AND kind=? AND revision=?", in.Statement, in.ID, in.Kind, in.ExpectedRevision)
		} else {
			r, e = tx.ExecContext(ctx, "DELETE FROM profile_notes WHERE id=? AND kind=? AND revision=?", in.ID, in.Kind, in.ExpectedRevision)
		}
		if e != nil {
			return ProfileEntryResult{}, e
		}
		n, _ := r.RowsAffected()
		if n != 1 {
			return ProfileEntryResult{}, errors.New("NOTE_REVISION_CONFLICT")
		}
	}
	return ProfileEntryResult{}, tx.Commit()
}

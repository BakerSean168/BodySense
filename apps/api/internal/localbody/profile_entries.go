package localbody

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

// Owner-UI-only entry operations. This is not an arbitrary SQL/agent tool.
// Local profile identity is established by the supervisor, never by a browser field.
type EquipmentEntry struct {
	ID           string  `json:"id"`
	DisplayName  string  `json:"display_name"`
	Notes        *string `json:"notes"`
	AccessKind   string  `json:"access_kind"`
	Availability string  `json:"availability"`
	ValidFrom    *string `json:"valid_from"`
	ValidUntil   *string `json:"valid_until"`
	Revision     int64   `json:"revision"`
	CreatedAt    string  `json:"created_at"`
	UpdatedAt    string  `json:"updated_at"`
}
type ProfileEntryInput struct {
	Operation        string              `json:"operation" jsonschema:"Owner UI entry operation (equipment, identity, record, attachment or note)"`
	ID               string              `json:"id,omitempty"`
	IdempotencyKey   string              `json:"idempotencyKey,omitempty"`
	ExpectedRevision int64               `json:"expectedRevision,omitempty"`
	DisplayName      string              `json:"displayName,omitempty"`
	Notes            *string             `json:"notes,omitempty"`
	AccessKind       string              `json:"accessKind,omitempty"`
	Availability     string              `json:"availability,omitempty"`
	ValidFrom        *string             `json:"validFrom,omitempty"`
	ValidUntil       *string             `json:"validUntil,omitempty"`
	Kind             string              `json:"kind,omitempty"`
	Statement        string              `json:"statement,omitempty"`
	Occurrence       string              `json:"occurrence,omitempty"`
	Identity         *LocalIdentityInput `json:"identity,omitempty"`
	Category         string              `json:"category,omitempty"`
	FileName         string              `json:"fileName,omitempty"`
	MimeType         string              `json:"mimeType,omitempty"`
	ContentBase64    string              `json:"contentBase64,omitempty"`
}
type ProfileEntryResult struct {
	Items         *[]EquipmentEntry  `json:"items,omitempty"`
	Asset         *EquipmentEntry    `json:"asset,omitempty"`
	Profile       *Projection        `json:"profile,omitempty"`
	Attachments   *[]LocalAttachment `json:"attachments,omitempty"`
	Attachment    *LocalAttachment   `json:"attachment,omitempty"`
	ContentBase64 string             `json:"contentBase64,omitempty"`
	Notes         *[]LocalNote       `json:"notes,omitempty"`
}

func requestDigest(in ProfileEntryInput) string {
	b, _ := json.Marshal(in)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
func entryID(operation, key string) (string, error) {
	if strings.TrimSpace(key) == "" || utf8.RuneCountInString(key) > 128 {
		return "", errors.New("INVALID_IDEMPOTENCY_KEY")
	}
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte("bodysense.local/"+operation+"/"+key)).String(), nil
}
func nextEntryRevision(ctx context.Context, tx *sql.Tx) (int64, error) {
	var rev int64
	e := tx.QueryRowContext(ctx, `SELECT coalesce(max(revision),0)+1 FROM (SELECT revision FROM facts UNION ALL SELECT revision FROM measurements UNION ALL SELECT revision FROM observations UNION ALL SELECT revision FROM episodes UNION ALL SELECT revision FROM safety UNION ALL SELECT revision FROM assessments UNION ALL SELECT revision FROM training_plans UNION ALL SELECT revision FROM diagnoses UNION ALL SELECT revision FROM sessions UNION ALL SELECT revision FROM equipment UNION ALL SELECT revision FROM personal_profile)`).Scan(&rev)
	return rev, e
}
func decodeEquipment(raw string, id string, rev int64) (EquipmentEntry, error) {
	var a EquipmentEntry
	if e := json.Unmarshal([]byte(raw), &a); e != nil {
		return a, e
	}
	// Do not manufacture fields for unrecognized legacy rows.
	if a.DisplayName == "" || a.CreatedAt == "" || a.UpdatedAt == "" || a.AccessKind == "" || a.Availability == "" {
		return a, errors.New("EQUIPMENT_RECORD_UNSUPPORTED")
	}
	a.ID = id
	a.Revision = rev
	return a, nil
}
func equipmentByID(ctx context.Context, tx *sql.Tx, id string) (EquipmentEntry, error) {
	var raw string
	var rev int64
	e := tx.QueryRowContext(ctx, "SELECT payload,revision FROM equipment WHERE id=?", id).Scan(&raw, &rev)
	if e != nil {
		return EquipmentEntry{}, e
	}
	return decodeEquipment(raw, id, rev)
}
func (s *Service) listEquipment(ctx context.Context) (ProfileEntryResult, error) {
	rows, e := s.db.QueryContext(ctx, `SELECT id,payload,revision FROM equipment WHERE coalesce(json_extract(payload,'$.availability'),'')!='retired' ORDER BY id LIMIT 201`)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	defer rows.Close()
	items := []EquipmentEntry{}
	for rows.Next() {
		var id, raw string
		var rev int64
		if e = rows.Scan(&id, &raw, &rev); e != nil {
			return ProfileEntryResult{}, e
		}
		a, e := decodeEquipment(raw, id, rev)
		if e != nil {
			return ProfileEntryResult{}, e
		}
		items = append(items, a)
	}
	if e = rows.Err(); e != nil {
		return ProfileEntryResult{}, e
	}
	if len(items) > 200 {
		return ProfileEntryResult{}, errors.New("EQUIPMENT_LIMIT")
	}
	return ProfileEntryResult{Items: &items}, nil
}
func validateEquipment(in *ProfileEntryInput) error {
	in.DisplayName = strings.TrimSpace(in.DisplayName)
	if in.DisplayName == "" || utf8.RuneCountInString(in.DisplayName) > 80 {
		return errors.New("INVALID_EQUIPMENT_NAME")
	}
	if in.Notes != nil {
		v := strings.TrimSpace(*in.Notes)
		if utf8.RuneCountInString(v) > 240 {
			return errors.New("INVALID_EQUIPMENT_NOTES")
		}
		if v == "" {
			in.Notes = nil
		} else {
			in.Notes = &v
		}
	}
	switch in.AccessKind {
	case "owned", "borrowed", "facility_access":
	default:
		return errors.New("INVALID_ACCESS_KIND")
	}
	switch in.Availability {
	case "available", "unavailable", "retired":
	default:
		return errors.New("INVALID_AVAILABILITY")
	}
	if in.Operation == "equipment.create" && in.Availability == "retired" {
		return errors.New("INVALID_AVAILABILITY")
	}
	for _, v := range []*string{in.ValidFrom, in.ValidUntil} {
		if v != nil {
			if _, e := time.Parse(time.RFC3339, *v); e != nil {
				return errors.New("INVALID_VALIDITY")
			}
		}
	}
	if in.ValidFrom != nil && in.ValidUntil != nil {
		from, _ := time.Parse(time.RFC3339, *in.ValidFrom)
		until, _ := time.Parse(time.RFC3339, *in.ValidUntil)
		if until.Before(from) {
			return errors.New("INVALID_VALIDITY")
		}
	}
	return nil
}
func (s *Service) writeEquipment(ctx context.Context, in ProfileEntryInput) (ProfileEntryResult, error) {
	if e := validateEquipment(&in); e != nil {
		return ProfileEntryResult{}, e
	}
	creating := in.Operation == "equipment.create"
	if creating {
		id, e := entryID(in.Operation, in.IdempotencyKey)
		if e != nil {
			return ProfileEntryResult{}, e
		}
		in.ID = id
	}
	if _, e := uuid.Parse(in.ID); e != nil {
		return ProfileEntryResult{}, errors.New("INVALID_EQUIPMENT_ID")
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	defer tx.Rollback()
	old, e := equipmentByID(ctx, tx, in.ID)
	if creating {
		if e == nil {
			// The same create request can be retried after a lost receipt. Never overwrite a newer asset.
			var request string
			if err := tx.QueryRowContext(ctx, "SELECT request_hash FROM profile_entry_requests WHERE id=?", in.ID).Scan(&request); err != nil || request != requestDigest(in) {
				return ProfileEntryResult{}, errors.New("IDEMPOTENCY_CONFLICT")
			}
			return ProfileEntryResult{Asset: &old}, nil
		}
		if !errors.Is(e, sql.ErrNoRows) {
			return ProfileEntryResult{}, e
		}
		var count int
		if e = tx.QueryRowContext(ctx, `SELECT count(*) FROM equipment WHERE coalesce(json_extract(payload,'$.availability'),'')!='retired'`).Scan(&count); e != nil {
			return ProfileEntryResult{}, e
		}
		if count >= 200 {
			return ProfileEntryResult{}, errors.New("EQUIPMENT_LIMIT")
		}
	} else {
		if e != nil {
			return ProfileEntryResult{}, e
		}
		if old.Revision != in.ExpectedRevision || old.Availability == "retired" {
			return ProfileEntryResult{}, errors.New("EQUIPMENT_REVISION_CONFLICT")
		}
	}
	if in.Availability != "retired" {
		rows, e := tx.QueryContext(ctx, `SELECT id,coalesce(json_extract(payload,'$.display_name'),json_extract(payload,'$.name'),'') FROM equipment WHERE coalesce(json_extract(payload,'$.availability'),'')!='retired' AND id!=?`, in.ID)
		if e != nil {
			return ProfileEntryResult{}, e
		}
		for rows.Next() {
			var id, name string
			if e = rows.Scan(&id, &name); e != nil {
				rows.Close()
				return ProfileEntryResult{}, e
			}
			if strings.EqualFold(strings.TrimSpace(name), in.DisplayName) {
				rows.Close()
				return ProfileEntryResult{}, errors.New("DUPLICATE_EQUIPMENT")
			}
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return ProfileEntryResult{}, e
		}
	}
	rev, e := nextEntryRevision(ctx, tx)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	a := EquipmentEntry{ID: in.ID, DisplayName: in.DisplayName, Notes: in.Notes, AccessKind: in.AccessKind, Availability: in.Availability, ValidFrom: in.ValidFrom, ValidUntil: in.ValidUntil, Revision: rev, CreatedAt: old.CreatedAt, UpdatedAt: now}
	if creating {
		a.CreatedAt = now
	}
	b, e := json.Marshal(a)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	if creating {
		if _, e = tx.ExecContext(ctx, "INSERT INTO equipment(id,payload,revision) VALUES(?,?,?)", a.ID, string(b), rev); e != nil {
			return ProfileEntryResult{}, e
		}
		if _, e = tx.ExecContext(ctx, "INSERT INTO profile_entry_requests(id,request_hash) VALUES(?,?)", a.ID, requestDigest(in)); e != nil {
			return ProfileEntryResult{}, e
		}
	} else {
		if _, e = tx.ExecContext(ctx, "UPDATE equipment SET payload=?,revision=? WHERE id=? AND revision=?", string(b), rev, a.ID, in.ExpectedRevision); e != nil {
			return ProfileEntryResult{}, e
		}
	}
	if e = tx.Commit(); e != nil {
		return ProfileEntryResult{}, e
	}
	return ProfileEntryResult{Asset: &a}, nil
}
func (s *Service) addRecord(ctx context.Context, in ProfileEntryInput) (ProfileEntryResult, error) {
	labels := map[string]string{"symptom": "身体感受", "health_history": "健康经历", "activity": "活动记录", "lifestyle": "生活习惯", "training_feedback": "训练反馈"}
	label, ok := labels[in.Kind]
	in.Statement = strings.TrimSpace(in.Statement)
	in.Occurrence = strings.TrimSpace(in.Occurrence)
	if !ok || in.Statement == "" || utf8.RuneCountInString(in.Statement) > 2000 || utf8.RuneCountInString(in.Occurrence) > 500 {
		return ProfileEntryResult{}, errors.New("INVALID_RECORD")
	}
	id, e := entryID(in.Operation, in.IdempotencyKey)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return ProfileEntryResult{}, e
	}
	defer tx.Rollback()
	request := requestDigest(in)
	var prior string
	e = tx.QueryRowContext(ctx, "SELECT request_hash FROM profile_entry_requests WHERE id=?", id).Scan(&prior)
	if e == nil {
		if prior != request {
			return ProfileEntryResult{}, errors.New("IDEMPOTENCY_CONFLICT")
		}
	} else {
		if !errors.Is(e, sql.ErrNoRows) {
			return ProfileEntryResult{}, e
		}
		rev, e := nextEntryRevision(ctx, tx)
		if e != nil {
			return ProfileEntryResult{}, e
		}
		// Store the original occurrence wording without fabricating a medical time.
		category := in.Kind
		if in.Kind == "lifestyle" {
			category = "habit"
		}
		raw, _ := json.Marshal(map[string]string{"source": "local-user-entry", "kind": in.Kind, "category": category, "label": label, "text": in.Statement, "occurrence": in.Occurrence})
		now := time.Now().UTC().Format(time.RFC3339Nano)
		if _, e = tx.ExecContext(ctx, "INSERT INTO facts(id,payload,status,observed_at,revision) VALUES(?,?,'user_confirmed',?,?)", id, string(raw), now, rev); e != nil {
			return ProfileEntryResult{}, e
		}
		if _, e = tx.ExecContext(ctx, "INSERT INTO profile_entry_requests(id,request_hash) VALUES(?,?)", id, request); e != nil {
			return ProfileEntryResult{}, e
		}
	}
	if e = tx.Commit(); e != nil {
		return ProfileEntryResult{}, e
	}
	p, e := s.ReadProfile(ctx)
	return ProfileEntryResult{Profile: &p}, e
}
func (s *Service) ProfileEntries(ctx context.Context, in ProfileEntryInput) (ProfileEntryResult, error) {
	switch in.Operation {
	case "equipment.list":
		return s.listEquipment(ctx)
	case "equipment.create", "equipment.update":
		return s.writeEquipment(ctx, in)
	case "record.add":
		return s.addRecord(ctx, in)
	case "identity.save":
		return s.saveIdentity(ctx, in)
	case "record.update", "record.delete":
		return s.changeRecord(ctx, in)
	case "attachment.list", "attachment.add", "attachment.get", "attachment.delete":
		return s.attachmentOperation(ctx, in)
	case "note.list", "note.add", "note.update", "note.delete":
		return s.noteOperation(ctx, in)
	default:
		return ProfileEntryResult{}, errors.New("UNKNOWN_PROFILE_ENTRY_OPERATION")
	}
}

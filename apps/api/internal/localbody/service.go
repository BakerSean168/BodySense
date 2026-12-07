// Package localbody owns the offline profile database. Neither UI nor MCP gets
// a database handle. No legacy repository, remote credentials or cloud is used.
package localbody

import (
	"context"
	"crypto/rand"
	"database/sql"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/bodysense/api/internal/domain/trainingplan"
	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schema string

type Service struct {
	db *sql.DB
	// assetsDir is the host-owned profile-private directory. The host mirrors
	// the package assets/ subtree into it before every spawn; the kernel only
	// reads it and never hands it to the UI.
	assetsDir string
}

type Projection struct {
	Source   string `json:"source"`
	AsOf     string `json:"asOf"`
	Revision int64  `json:"revision"`
	Status   string `json:"status"`
	Data     any    `json:"data"`
}

type Document struct {
	ID         string          `json:"id"`
	Summary    string          `json:"summary"`
	Payload    json.RawMessage `json:"payload"`
	PlanStatus string          `json:"planStatus,omitempty"`
}

// Open accepts only a directory resolved by the trusted profile supervisor.
// One sidecar per profile is enforced by the host, not by renderer identity.
func Open(ctx context.Context, dataDir, assetsDir string) (*Service, error) {
	for _, dir := range []string{dataDir, assetsDir} {
		if !filepath.IsAbs(dir) {
			return nil, errors.New("profile paths must be absolute")
		}
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
		info, err := os.Lstat(dir)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil, errors.New("invalid profile directory")
		}
	}
	for _, dir := range []string{dataDir, assetsDir} {
		if err := os.Chmod(dir, 0700); err != nil {
			return nil, err
		}
	}
	path := filepath.Join(dataDir, "body.sqlite")
	// Reject a symlink at the database boundary, including pre-existing files.
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err == nil {
		f.Close()
	} else if !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("invalid database file")
	}
	if err := os.Chmod(path, 0600); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	// DELETE journal makes a stopped-sidecar snapshot self-contained.
	if _, err = db.ExecContext(ctx, "PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON;"); err != nil {
		db.Close()
		return nil, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		db.Close()
		return nil, err
	}
	if _, err = tx.ExecContext(ctx, schema); err != nil {
		_ = tx.Rollback()
		db.Close()
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		db.Close()
		return nil, err
	}
	return &Service{db: db, assetsDir: assetsDir}, nil
}
func (s *Service) Close() error                     { return s.db.Close() }
func (s *Service) Health(ctx context.Context) error { return s.db.PingContext(ctx) }
func projection(source, status string, revision int64, data any) Projection {
	return Projection{Source: source, AsOf: time.Now().UTC().Format(time.RFC3339Nano), Revision: revision, Status: status, Data: data}
}

func (s *Service) BodySummary(ctx context.Context) (Projection, error) {
	// One SQL snapshot, bounded aggregates: never send the full health ledger to AI.
	var revision int64
	var facts, measurements, episodes, restrictions int
	err := s.db.QueryRowContext(ctx, `SELECT
 (SELECT count(*) FROM facts), (SELECT count(*) FROM measurements),
 (SELECT count(*) FROM episodes), (SELECT count(*) FROM safety),
 coalesce((SELECT max(revision) FROM (
 SELECT revision FROM facts UNION ALL SELECT revision FROM measurements
 UNION ALL SELECT revision FROM episodes UNION ALL SELECT revision FROM safety
 UNION ALL SELECT revision FROM assessments UNION ALL SELECT revision FROM training_plans
 UNION ALL SELECT revision FROM diagnoses UNION ALL SELECT revision FROM sessions
 UNION ALL SELECT revision FROM equipment UNION ALL SELECT revision FROM observations)),0)`).Scan(&facts, &measurements, &episodes, &restrictions, &revision)
	if err != nil {
		return Projection{}, err
	}
	status := "available"
	if revision == 0 {
		status = "empty"
	}
	return projection("bodysense.body", status, revision, map[string]any{
		"factCount": facts, "measurementCount": measurements, "episodeCount": episodes, "restrictionCount": restrictions,
		// The iframe only ever learns whether the licensed atlas is fully
		// staged; see assetsAvailable for the expected path and four checks.
		"assetsAvailable": s.assetsAvailable(),
	}), nil
}

// The host mirrors the package assets/ subtree into the profile-private assets
// directory unchanged, so these package-relative paths are also the staged
// paths.
const (
	atlasRelativePath        = "anatomy/z-anatomy-muscles-v1.glb"
	atlasAttributionRelative = "anatomy/z-anatomy-muscles-v1.ATTRIBUTION.txt"
	glbMagic                 = "glTF"
)

// assetsAvailable reports whether the licensed atlas is completely staged.
// True requires all four, otherwise false:
//  1. <assetsDir>/anatomy/z-anatomy-muscles-v1.glb exists;
//  2. it is a regular, non-symlink file with size > 0;
//  3. its first four bytes are the glTF magic;
//  4. <assetsDir>/anatomy/z-anatomy-muscles-v1.ATTRIBUTION.txt exists as a
//     regular, non-symlink, non-empty file (CC BY-SA attribution travels with
//     the atlas; without it the asset is not fully staged).
//
// It runs on every BodySummary call and never caches: the host re-stages before
// each spawn, so a cached true could outlive an uninstall or replacement. An
// unreadable assets directory is false, never an error. Only the boolean leaves
// this package; no path, size, hash or file content is projected.
func (s *Service) assetsAvailable() bool {
	glb := filepath.Join(s.assetsDir, filepath.FromSlash(atlasRelativePath))
	if !regularNonEmptyFile(glb) {
		return false
	}
	if !regularNonEmptyFile(filepath.Join(s.assetsDir, filepath.FromSlash(atlasAttributionRelative))) {
		return false
	}
	f, err := os.Open(glb)
	if err != nil {
		return false
	}
	defer f.Close()
	var magic [4]byte
	if _, err := io.ReadFull(f, magic[:]); err != nil {
		return false
	}
	return string(magic[:]) == glbMagic
}

func regularNonEmptyFile(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

func (s *Service) Assessment(ctx context.Context, id string) (Projection, error) {
	return s.document(ctx, "assessment", id)
}
func (s *Service) TrainingPlan(ctx context.Context, id string) (Projection, error) {
	return s.document(ctx, "training_plan", id)
}
func (s *Service) document(ctx context.Context, kind, id string) (Projection, error) {
	table := "assessments"
	extra := "''"
	if kind == "training_plan" {
		table = "training_plans"
		extra = "plan_status"
	}
	query := "SELECT id,summary,payload,status,observed_at,revision," + extra + " FROM " + table + " WHERE status='user_confirmed'"
	args := []any{}
	if id != "" {
		query += " AND id=?"
		args = append(args, id)
	}
	query += " ORDER BY observed_at DESC,id DESC LIMIT 1"
	var d Document
	var status, observed string
	var revision int64
	var payload string
	err := s.db.QueryRowContext(ctx, query, args...).Scan(&d.ID, &d.Summary, &payload, &status, &observed, &revision, &d.PlanStatus)
	if errors.Is(err, sql.ErrNoRows) {
		return projection("bodysense.body/"+kind, "not_found", 0, nil), nil
	}
	if err != nil {
		return Projection{}, err
	}
	// Reuse Go-owned domain validation; no second TS plan status authority.
	if kind == "training_plan" && !trainingplan.PlanStatus(d.PlanStatus).Valid() {
		return Projection{}, errors.New("invalid plan state")
	}
	d.Payload = json.RawMessage(payload)
	result := projection("bodysense.body/"+kind+"/"+d.ID, status, revision, d)
	result.AsOf = observed
	return result, nil
}

// ContextSummary is the only payload eligible for S2 context.write. It carries
// a summary, never Document.Payload or a full measurement/fact/safety history.
type ContextSummary struct {
	DatasetID  string `json:"datasetId"`
	ObjectType string `json:"objectType"`
	ObjectID   string `json:"objectId"`
	Revision   int64  `json:"revision"`
	Status     string `json:"status"`
	SourceRef  string `json:"sourceRef"`
	ObservedAt string `json:"observedAt"`
	Layer      string `json:"layer"`
	Summary    string `json:"summary"`
}

// PrepareContextSummary reads confirmation from the domain database, never a
// model-supplied flag. This is intentionally absent from the read-only MCP API.
// TODO(宿主接口): after the exact user confirmation command, deliver this DTO
// through context.write:own. Await S2 conflict and write receipts; do not write
// Markdown or the host index directly, nor mark delivery complete beforehand.
func (s *Service) PrepareContextSummary(ctx context.Context, kind, id, layer string) (ContextSummary, error) {
	if (kind != "assessment" && kind != "training_plan") || id == "" || (layer != "daily" && layer != "digest") {
		return ContextSummary{}, errors.New("invalid context summary scope")
	}
	p, err := s.document(ctx, kind, id)
	if err != nil {
		return ContextSummary{}, err
	}
	if p.Status != "user_confirmed" {
		return ContextSummary{}, errors.New("confirmed document required")
	}
	d, ok := p.Data.(Document)
	if !ok {
		return ContextSummary{}, errors.New("document unavailable")
	}
	return ContextSummary{DatasetID: "bodysense.body", ObjectType: kind, ObjectID: d.ID, Revision: p.Revision, Status: p.Status, SourceRef: p.Source, ObservedAt: p.AsOf, Layer: layer, Summary: d.Summary}, nil
}

// TaskProposalKey identifies the single outbox receipt slot for one confirmed
// plan revision and one operation. The SQLite unique key is the idempotency
// guard; no background retry or reconciliation reads this table.
type TaskProposalKey struct {
	PlanID       string
	PlanRevision int64
	Operation    string
}

type TaskProposalReceipt struct {
	ID             string `json:"id"`
	PlanID         string `json:"planId"`
	PlanRevision   int64  `json:"planRevision"`
	Operation      string `json:"operation"`
	SourceRevision string `json:"sourceRevision"`
	Receipt        any    `json:"receipt"`
	Status         string `json:"status"`
	CreatedAt      string `json:"createdAt"`
}

var ErrPlanRevisionNotFound = errors.New("confirmed plan revision not found")

func validProposalKey(key TaskProposalKey) bool {
	return key.PlanID != "" && len(key.PlanID) <= 128 && key.PlanRevision > 0 &&
		key.Operation != "" && len(key.Operation) <= 128
}

// TaskProposal reads the recorded receipt for one key. status "none" with nil
// data means the plugin may propose; "proposed" means it must not propose again.
func (s *Service) TaskProposal(ctx context.Context, key TaskProposalKey) (Projection, error) {
	if !validProposalKey(key) {
		return Projection{}, errors.New("invalid task proposal key")
	}
	receipt, found, err := s.taskProposalReceipt(ctx, key)
	if err != nil {
		return Projection{}, err
	}
	if !found {
		return projection("bodysense.body/task_proposal", "none", 0, nil), nil
	}
	return projection("bodysense.body/task_proposal", "proposed", key.PlanRevision, receipt), nil
}

// RecordTaskProposal stores the host receipt only after a successful proposal.
// Replaying the same key returns the first receipt, so a duplicate confirmation
// cannot create a second record.
func (s *Service) RecordTaskProposal(ctx context.Context, key TaskProposalKey, sourceRevision string, receipt json.RawMessage) (Projection, error) {
	if !validProposalKey(key) || strings.TrimSpace(sourceRevision) == "" || len(sourceRevision) > 4000 {
		return Projection{}, errors.New("invalid task proposal receipt")
	}
	if len(receipt) == 0 || !json.Valid(receipt) {
		return Projection{}, errors.New("invalid task proposal receipt payload")
	}
	var payload any
	if err := json.Unmarshal(receipt, &payload); err != nil || payload == nil {
		return Projection{}, errors.New("invalid task proposal receipt payload")
	}
	// A receipt must belong to the confirmed revision it was proposed from;
	// an unknown, draft or newer revision fails closed.
	var exists int
	if err := s.db.QueryRowContext(ctx,
		`SELECT 1 FROM training_plans WHERE id=? AND revision=? AND status='user_confirmed'`,
		key.PlanID, key.PlanRevision).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Projection{}, ErrPlanRevisionNotFound
		}
		return Projection{}, err
	}
	if _, err := s.db.ExecContext(ctx,
		`INSERT INTO task_proposal_outbox
		 (id,plan_id,plan_revision,operation,source_revision,receipt,status,created_at)
		 VALUES (?,?,?,?,?,?,'proposed',?)
		 ON CONFLICT(plan_id,plan_revision,operation) DO NOTHING`,
		newReceiptID(), key.PlanID, key.PlanRevision, key.Operation, sourceRevision,
		string(receipt), time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return Projection{}, err
	}
	recorded, found, err := s.taskProposalReceipt(ctx, key)
	if err != nil {
		return Projection{}, err
	}
	if !found {
		return Projection{}, errors.New("task proposal receipt unavailable")
	}
	return projection("bodysense.body/task_proposal", "proposed", key.PlanRevision, recorded), nil
}

func (s *Service) taskProposalReceipt(ctx context.Context, key TaskProposalKey) (TaskProposalReceipt, bool, error) {
	var receipt TaskProposalReceipt
	var raw string
	err := s.db.QueryRowContext(ctx,
		`SELECT id,plan_id,plan_revision,operation,source_revision,receipt,status,created_at
		 FROM task_proposal_outbox WHERE plan_id=? AND plan_revision=? AND operation=?`,
		key.PlanID, key.PlanRevision, key.Operation).
		Scan(&receipt.ID, &receipt.PlanID, &receipt.PlanRevision, &receipt.Operation,
			&receipt.SourceRevision, &raw, &receipt.Status, &receipt.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return TaskProposalReceipt{}, false, nil
	}
	if err != nil {
		return TaskProposalReceipt{}, false, err
	}
	if err := json.Unmarshal([]byte(raw), &receipt.Receipt); err != nil {
		return TaskProposalReceipt{}, false, err
	}
	return receipt, true, nil
}

func newReceiptID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "tp_" + time.Now().UTC().Format("20060102150405.000000000")
	}
	return "tp_" + hex.EncodeToString(b[:])
}

// ContextWriteLookup asks for the latest successful context.write receipt of
// one object. The returned domain revision tells the plugin whether the
// currently displayed revision is already written, while an older receipt
// supplies the host-minted revision needed for the next update write.
type ContextWriteLookup struct {
	ObjectType string
	ObjectID   string
	Operation  string
}

// ContextWriteKey identifies one receipt slot. DomainRevision is the kernel's
// integer revision; the host content-hash revision is only ever HostRevision.
// The SQLite unique key is the idempotency guard; no background retry or
// reconciliation reads this table.
type ContextWriteKey struct {
	ObjectType     string
	ObjectID       string
	DomainRevision int64
	Operation      string
}

type ContextWriteReceipt struct {
	ID             string `json:"id"`
	ObjectType     string `json:"objectType"`
	ObjectID       string `json:"objectId"`
	DomainRevision int64  `json:"domainRevision"`
	Operation      string `json:"operation"`
	SourceRef      string `json:"sourceRef"`
	HostRevision   string `json:"hostRevision"`
	Receipt        any    `json:"receipt"`
	Status         string `json:"status"`
	CreatedAt      string `json:"createdAt"`
}

var ErrConfirmedRevisionNotFound = errors.New("confirmed revision not found")

func validContextObject(objectType string) bool {
	return objectType == "assessment" || objectType == "training_plan"
}

func validContextWriteLookup(lookup ContextWriteLookup) bool {
	return validContextObject(lookup.ObjectType) && lookup.ObjectID != "" && len(lookup.ObjectID) <= 128 &&
		lookup.Operation != "" && len(lookup.Operation) <= 128
}

func validContextWriteKey(key ContextWriteKey) bool {
	return validContextObject(key.ObjectType) && key.ObjectID != "" && len(key.ObjectID) <= 128 &&
		key.DomainRevision > 0 && key.Operation != "" && len(key.Operation) <= 128
}

// ContextWrite returns the latest recorded receipt for one object. status
// "none" with nil data means no context write exists yet.
func (s *Service) ContextWrite(ctx context.Context, lookup ContextWriteLookup) (Projection, error) {
	if !validContextWriteLookup(lookup) {
		return Projection{}, errors.New("invalid context write lookup")
	}
	receipt, found, err := s.contextWriteReceipt(ctx, lookup)
	if err != nil {
		return Projection{}, err
	}
	if !found {
		return projection("bodysense.body/context_write", "none", 0, nil), nil
	}
	return projection("bodysense.body/context_write", "written", receipt.DomainRevision, receipt), nil
}

// RecordContextWrite stores the host receipt only after a successful write.
// Replaying the same key returns the first receipt, so a duplicate confirmation
// cannot create a second record.
func (s *Service) RecordContextWrite(ctx context.Context, key ContextWriteKey, sourceRef, hostRevision string, receipt json.RawMessage) (Projection, error) {
	if !validContextWriteKey(key) || strings.TrimSpace(sourceRef) == "" || len(sourceRef) > 4000 ||
		strings.TrimSpace(hostRevision) == "" || len(hostRevision) > 256 {
		return Projection{}, errors.New("invalid context write receipt")
	}
	if len(receipt) == 0 || !json.Valid(receipt) {
		return Projection{}, errors.New("invalid context write receipt payload")
	}
	var payload any
	if err := json.Unmarshal(receipt, &payload); err != nil || payload == nil {
		return Projection{}, errors.New("invalid context write receipt payload")
	}
	// A receipt must belong to the confirmed revision it was written from; an
	// unknown, draft or newer revision fails closed.
	table := "assessments"
	if key.ObjectType == "training_plan" {
		table = "training_plans"
	}
	var exists int
	if err := s.db.QueryRowContext(ctx,
		`SELECT 1 FROM `+table+` WHERE id=? AND revision=? AND status='user_confirmed'`,
		key.ObjectID, key.DomainRevision).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Projection{}, ErrConfirmedRevisionNotFound
		}
		return Projection{}, err
	}
	if _, err := s.db.ExecContext(ctx,
		`INSERT INTO context_write_outbox
		 (id,object_type,object_id,domain_revision,operation,source_ref,host_revision,receipt,status,created_at)
		 VALUES (?,?,?,?,?,?,?,?,'written',?)
		 ON CONFLICT(object_type,object_id,domain_revision,operation) DO NOTHING`,
		newContextReceiptID(), key.ObjectType, key.ObjectID, key.DomainRevision, key.Operation,
		sourceRef, hostRevision, string(receipt), time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return Projection{}, err
	}
	recorded, found, err := s.contextWriteReceipt(ctx, ContextWriteLookup{
		ObjectType: key.ObjectType,
		ObjectID:   key.ObjectID,
		Operation:  key.Operation,
	})
	if err != nil {
		return Projection{}, err
	}
	if !found {
		return Projection{}, errors.New("context write receipt unavailable")
	}
	return projection("bodysense.body/context_write", "written", recorded.DomainRevision, recorded), nil
}

func (s *Service) contextWriteReceipt(ctx context.Context, lookup ContextWriteLookup) (ContextWriteReceipt, bool, error) {
	var receipt ContextWriteReceipt
	var raw string
	err := s.db.QueryRowContext(ctx,
		`SELECT id,object_type,object_id,domain_revision,operation,source_ref,host_revision,receipt,status,created_at
		 FROM context_write_outbox WHERE object_type=? AND object_id=? AND operation=?
		 ORDER BY domain_revision DESC, created_at DESC LIMIT 1`,
		lookup.ObjectType, lookup.ObjectID, lookup.Operation).
		Scan(&receipt.ID, &receipt.ObjectType, &receipt.ObjectID, &receipt.DomainRevision,
			&receipt.Operation, &receipt.SourceRef, &receipt.HostRevision, &raw,
			&receipt.Status, &receipt.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ContextWriteReceipt{}, false, nil
	}
	if err != nil {
		return ContextWriteReceipt{}, false, err
	}
	if err := json.Unmarshal([]byte(raw), &receipt.Receipt); err != nil {
		return ContextWriteReceipt{}, false, err
	}
	return receipt, true, nil
}

func newContextReceiptID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "cw_" + time.Now().UTC().Format("20060102150405.000000000")
	}
	return "cw_" + hex.EncodeToString(b[:])
}

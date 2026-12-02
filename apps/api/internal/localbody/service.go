// Package localbody owns the offline profile database. Neither UI nor MCP gets
// a database handle. No legacy repository, remote credentials or cloud is used.
package localbody

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/bodysense/api/internal/domain/trainingplan"
	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schema string

type Service struct{ db *sql.DB }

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
	return &Service{db: db}, nil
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
		// TODO(宿主接口): private asset protocol and verified atlas descriptor. A
		// database path or remote CDN URL must never be handed to the iframe.
		"assetsAvailable": false,
	}), nil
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

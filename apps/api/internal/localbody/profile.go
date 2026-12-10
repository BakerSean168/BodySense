package localbody

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
	_ "time/tzdata"
	"unicode/utf8"
)

// All values are self-reported and optional. No inference or remote transfer.
type PersonalProfile struct {
	Nickname        string   `json:"nickname,omitempty"`
	Gender          string   `json:"gender,omitempty"`
	BirthDate       string   `json:"birthDate,omitempty"`
	HeightCm        float64  `json:"heightCm,omitempty"`
	WeightKg        float64  `json:"weightKg,omitempty"`
	Activity        string   `json:"activity,omitempty"`
	Sleep           string   `json:"sleep,omitempty"`
	Exercise        string   `json:"exercise,omitempty"`
	Nutrition       string   `json:"nutrition,omitempty"`
	InjuryHistory   string   `json:"injuryHistory,omitempty"`
	Substances      string   `json:"substances,omitempty"`
	DiscomfortAreas []string `json:"discomfortAreas,omitempty"`
	TimeZone        string   `json:"timeZone,omitempty"`
	UnitPreference  string   `json:"unitPreference,omitempty"`
}
type ProfileSaveInput struct {
	ExpectedRevision int64           `json:"expectedRevision"`
	Profile          PersonalProfile `json:"profile"`
}
type ProfileRecord struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Label      string `json:"label"`
	Text       string `json:"text"`
	ObservedAt string `json:"observedAt"`
	Occurrence string `json:"occurrence,omitempty"`
	Revision   int64  `json:"revision,omitempty"`
	Editable   bool   `json:"editable,omitempty"`
}
type ProfileSnapshot struct {
	Initialized    bool             `json:"initialized"`
	Profile        *PersonalProfile `json:"profile"`
	Records        []ProfileRecord  `json:"records"`
	Equipment      []ProfileRecord  `json:"equipment"`
	RecordCount    int              `json:"recordCount"`
	HabitCount     int              `json:"habitCount"`
	EquipmentCount int              `json:"equipmentCount"`
}

func trimProfile(p *PersonalProfile) error {
	for _, value := range []*string{&p.Nickname, &p.Gender, &p.BirthDate, &p.Activity, &p.Sleep, &p.Exercise, &p.Nutrition, &p.InjuryHistory, &p.Substances, &p.TimeZone, &p.UnitPreference} {
		*value = strings.TrimSpace(*value)
		if utf8.RuneCountInString(*value) > 1000 {
			return errors.New("PROFILE_TEXT_TOO_LONG")
		}
	}
	if utf8.RuneCountInString(p.Nickname) > 64 {
		return errors.New("INVALID_NICKNAME")
	}
	if p.Gender != "" && p.Gender != "male" && p.Gender != "female" && p.Gender != "other" {
		return errors.New("INVALID_GENDER")
	}
	if p.BirthDate != "" {
		d, e := time.Parse("2006-01-02", p.BirthDate)
		if e != nil || d.After(time.Now()) || d.Before(time.Now().AddDate(-150, 0, 0)) {
			return errors.New("INVALID_BIRTH_DATE")
		}
	}
	if p.TimeZone != "" {
		if len(p.TimeZone) > 128 || p.TimeZone == "Local" {
			return errors.New("INVALID_TIME_ZONE")
		}
		if _, e := time.LoadLocation(p.TimeZone); e != nil {
			return errors.New("INVALID_TIME_ZONE")
		}
	}
	if p.UnitPreference != "" && p.UnitPreference != "metric" && p.UnitPreference != "imperial" {
		return errors.New("INVALID_UNIT")
	}
	validAreas := map[string]bool{"neck": true, "shoulder": true, "upper_back": true, "lower_back": true, "hip": true, "leg": true, "arm_wrist": true, "none": true}
	seen := map[string]bool{}
	for _, a := range p.DiscomfortAreas {
		if !validAreas[a] || seen[a] {
			return errors.New("INVALID_DISCOMFORT_AREA")
		}
		seen[a] = true
	}
	if seen["none"] && len(seen) > 1 {
		return errors.New("INVALID_DISCOMFORT_AREA")
	}
	for _, v := range []struct{ n, min, max float64 }{{p.HeightCm, 30, 300}, {p.WeightKg, 1, 600}} {
		if math.IsNaN(v.n) || math.IsInf(v.n, 0) || (v.n != 0 && (v.n < v.min || v.n > v.max)) {
			return errors.New("INVALID_MEASUREMENT")
		}
	}
	return nil
}
func (s *Service) ReadProfile(ctx context.Context) (Projection, error) {
	tx, e := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if e != nil {
		return Projection{}, e
	}
	defer tx.Rollback()
	var raw string
	var rev int64
	snap := ProfileSnapshot{Records: []ProfileRecord{}, Equipment: []ProfileRecord{}}
	e = tx.QueryRowContext(ctx, "SELECT payload,revision FROM personal_profile WHERE id=1").Scan(&raw, &rev)
	if e == nil {
		var p PersonalProfile
		if e = json.Unmarshal([]byte(raw), &p); e != nil {
			return Projection{}, e
		}
		snap.Profile = &p
		if e = tx.QueryRowContext(ctx, "SELECT initialized FROM personal_profile_state WHERE id=1").Scan(&snap.Initialized); e != nil {
			return Projection{}, e
		}
	} else if !errors.Is(e, sql.ErrNoRows) {
		return Projection{}, e
	}
	e = tx.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM facts)+(SELECT count(*) FROM measurements)+(SELECT count(*) FROM observations)+(SELECT count(*) FROM episodes), (SELECT count(*) FROM facts WHERE json_extract(payload,'$.category')='habit'), (SELECT count(*) FROM equipment WHERE coalesce(json_extract(payload,'$.availability'),'')!='retired')`).Scan(&snap.RecordCount, &snap.HabitCount, &snap.EquipmentCount)
	if e != nil {
		return Projection{}, e
	}
	rows, e := tx.QueryContext(ctx, `SELECT id,kind,label,body,observed,occurrence,revision,editable FROM (
 SELECT id,'fact' kind,coalesce(json_extract(payload,'$.label'),'身体事实') label,substr(coalesce(json_extract(payload,'$.text'),json_extract(payload,'$.statement'),json_extract(payload,'$.summary'),'详情暂不支持展示'),1,2000) body,observed_at observed,coalesce(json_extract(payload,'$.occurrence'),'') occurrence,revision,coalesce(json_extract(payload,'$.source')='local-user-entry',0) editable FROM facts
 UNION ALL SELECT id,'measurement',CASE metric WHEN 'height_cm' THEN '身高' WHEN 'weight_kg' THEN '体重' ELSE metric END,printf('%g %s',value,unit),observed_at,'',revision,0 FROM measurements
 UNION ALL SELECT id,'observation','观察',substr(coalesce(json_extract(payload,'$.text'),json_extract(payload,'$.summary'),'详情暂不支持展示'),1,2000),observed_at,'',revision,0 FROM observations
 UNION ALL SELECT id,'episode','经历',substr(coalesce(json_extract(payload,'$.text'),json_extract(payload,'$.summary'),'详情暂不支持展示'),1,2000),coalesce(json_extract(payload,'$.observed_at'),json_extract(payload,'$.started_at'),''),'',revision,0 FROM episodes
 ) ORDER BY observed DESC,id LIMIT 100`)
	if e != nil {
		return Projection{}, e
	}
	for rows.Next() {
		var r ProfileRecord
		if e = rows.Scan(&r.ID, &r.Kind, &r.Label, &r.Text, &r.ObservedAt, &r.Occurrence, &r.Revision, &r.Editable); e != nil {
			rows.Close()
			return Projection{}, e
		}
		snap.Records = append(snap.Records, r)
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return Projection{}, e
	}
	rows, e = tx.QueryContext(ctx, `SELECT id,'equipment','器材',substr(coalesce(json_extract(payload,'$.display_name'),json_extract(payload,'$.name'),json_extract(payload,'$.title'),'详情暂不支持展示'),1,2000),'' FROM equipment WHERE coalesce(json_extract(payload,'$.availability'),'')!='retired' ORDER BY id LIMIT 100`)
	if e != nil {
		return Projection{}, e
	}
	for rows.Next() {
		var r ProfileRecord
		if e = rows.Scan(&r.ID, &r.Kind, &r.Label, &r.Text, &r.ObservedAt); e != nil {
			rows.Close()
			return Projection{}, e
		}
		snap.Equipment = append(snap.Equipment, r)
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return Projection{}, e
	}
	if e = tx.Commit(); e != nil {
		return Projection{}, e
	}
	return projection("bodysense.body/profile", "available", rev, snap), nil
}
func (s *Service) SaveProfile(ctx context.Context, in ProfileSaveInput) (Projection, error) {
	p := in.Profile
	if e := trimProfile(&p); e != nil {
		return Projection{}, e
	}
	raw, e := json.Marshal(p)
	if e != nil {
		return Projection{}, e
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return Projection{}, e
	}
	defer tx.Rollback()
	var old int64
	e = tx.QueryRowContext(ctx, "SELECT revision FROM personal_profile WHERE id=1").Scan(&old)
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		return Projection{}, e
	}
	if old != in.ExpectedRevision {
		return Projection{}, errors.New("PROFILE_REVISION_CONFLICT")
	}
	var rev int64
	e = tx.QueryRowContext(ctx, `SELECT max(rev)+1 FROM (SELECT ? rev UNION ALL SELECT revision FROM facts UNION ALL SELECT revision FROM measurements UNION ALL SELECT revision FROM observations UNION ALL SELECT revision FROM episodes UNION ALL SELECT revision FROM assessments UNION ALL SELECT revision FROM training_plans UNION ALL SELECT revision FROM diagnoses UNION ALL SELECT revision FROM safety UNION ALL SELECT revision FROM sessions UNION ALL SELECT revision FROM equipment)`, old).Scan(&rev)
	if e != nil {
		return Projection{}, e
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, e = tx.ExecContext(ctx, `INSERT INTO personal_profile VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, revision=excluded.revision, updated_at=excluded.updated_at`, string(raw), rev, now); e != nil {
		return Projection{}, e
	}
	if _, e = tx.ExecContext(ctx, "INSERT INTO personal_profile_state VALUES(1,1) ON CONFLICT(id) DO UPDATE SET initialized=1"); e != nil {
		return Projection{}, e
	}
	// Only these reserved baseline IDs are writable here. Do not modify unrelated
	// records or manufacture symptom/diagnosis rows from onboarding answers.
	for _, m := range []struct {
		key, unit string
		value     float64
	}{{"height_cm", "cm", p.HeightCm}, {"weight_kg", "kg", p.WeightKg}} {
		id := "profile-baseline:" + m.key
		if m.value == 0 {
			_, e = tx.ExecContext(ctx, "DELETE FROM measurements WHERE id=? AND source='profile-baseline'", id)
		} else {
			_, e = tx.ExecContext(ctx, `INSERT INTO measurements VALUES(?,?,?,?,?,?, 'profile-baseline') ON CONFLICT(id) DO UPDATE SET value=excluded.value,observed_at=excluded.observed_at,revision=excluded.revision WHERE measurements.source='profile-baseline'`, id, m.key, m.value, m.unit, now, rev)
		}
		if e != nil {
			return Projection{}, e
		}
	}
	for _, f := range []struct{ key, label, category, value string }{{"activity", "生活习惯", "habit", p.Activity}, {"sleep", "生活习惯", "habit", p.Sleep}, {"exercise", "生活习惯", "habit", p.Exercise}, {"nutrition", "生活习惯", "habit", p.Nutrition}, {"substances", "生活习惯", "habit", p.Substances}, {"injury", "健康经历", "history", p.InjuryHistory}} {
		id := "profile-baseline:" + f.key
		if f.value == "" {
			_, e = tx.ExecContext(ctx, `DELETE FROM facts WHERE id=? AND json_extract(payload,'$.source')='profile-baseline'`, id)
		} else {
			b, _ := json.Marshal(map[string]string{"source": "profile-baseline", "category": f.category, "label": f.label, "text": f.value})
			_, e = tx.ExecContext(ctx, `INSERT INTO facts VALUES(?,?,'user_confirmed',?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,observed_at=excluded.observed_at,revision=excluded.revision WHERE json_extract(facts.payload,'$.source')='profile-baseline'`, id, string(b), now, rev)
		}
		if e != nil {
			return Projection{}, fmt.Errorf("baseline save: %w", e)
		}
	}
	if e = tx.Commit(); e != nil {
		return Projection{}, e
	}
	return s.ReadProfile(ctx)
}

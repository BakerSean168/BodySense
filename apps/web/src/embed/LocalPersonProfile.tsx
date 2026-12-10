import { useRef, useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { PersonWindowFrame } from "@/features/body-canvas/windows/person/PersonWindow";
import { EquipmentCategory } from "@/features/body-canvas/windows/person/categories/EquipmentCategory";
import { BodyFactRecordList } from "@/features/body-canvas/components/BodyFactRecordList";
import { BodyFactRecordsAddDialog } from "@/features/body-canvas/components/BodyFactRecordsAddDialog";
import {
  BodyFactRecordsEmpty,
  BodyFactRecordsLoading,
} from "@/features/body-canvas/components/BodyFactRecordsStates";
import { PersonDataError } from "@/features/body-canvas/windows/person/categories/PersonDataError";
import { PersonFormDialog } from "@/features/body-canvas/windows/person/PersonFormDialog";
import { PersonConfirmDialog } from "@/features/body-canvas/windows/person/PersonConfirmDialog";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/Input";
import { LocalAttachmentCategory } from "./LocalAttachmentCategory";
import { LocalNotesCategory } from "./LocalNotesCategory";
import { useThemeClass } from "@/features/body-canvas/windows/person/useThemeClass";
import {
  getProfileCategoryMeta,
  type ProfileCategoryId,
} from "@/features/body-canvas/model/profileCategories";
import { type BodyFactKind } from "@/features/body-canvas/model/bodyFactPresentation";
import { formatInstantInZone } from "@/features/profile/model/profilePreferences";
import type { EquipmentInventoryPort } from "@/features/profile/services/equipmentService";
import type { EmbedBridge, LocalProfileSnapshot } from "./bridge";

export type LocalRecordDraft = {
  idempotencyKey: string;
  kind: BodyFactKind;
  statement: string;
  occurrence: string;
};

/** Embed uses the native category views; local storage is an explicit data port.
 * The bounded local timeline is not a fabricated cloud ledger or clinical diagnosis. */
export function LocalPersonProfile({
  query,
  category,
  onEdit,
  addOpen,
  onAddOpenChange,
  equipmentService,
  onSaveRecord,
  onChangeRecord,
  bridge,
  identityOverlay,
}: {
  query: UseQueryResult<LocalProfileSnapshot>;
  bridge: EmbedBridge;
  identityOverlay?: ReactNode;
  onChangeRecord: (
    input: {
      id: string;
      expectedRevision: number;
      statement?: string;
      occurrence?: string;
    },
    remove?: boolean,
  ) => Promise<void>;
  category: ProfileCategoryId;
  onEdit: () => void;
  addOpen: boolean;
  onAddOpenChange: (open: boolean) => void;
  equipmentService: EquipmentInventoryPort;
  onSaveRecord: (draft: LocalRecordDraft) => Promise<void>;
}) {
  const mobile = useMediaQuery("(max-width: 760px)");
  const themeAnchor = useRef<HTMLDivElement>(null);
  const themeClass = useThemeClass(themeAnchor);
  const snapshot = query.data?.data;
  const zone =
    snapshot?.profile?.timeZone ||
    Intl.DateTimeFormat().resolvedOptions().timeZone ||
    "UTC";
  const habitsOnly = category === "habits";
  const [kind, setKind] = useState<BodyFactKind>(
    habitsOnly ? "lifestyle" : "symptom",
  );
  const [statement, setStatement] = useState("");
  const [when, setWhen] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [subview, setSubview] = useState<"hypothesis" | "episode" | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editText, setEditText] = useState("");
  const [editWhen, setEditWhen] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const selectedRow = snapshot?.records.find(
    (r) => `${r.kind}:${r.id}` === selected,
  );
  const mutateSelected = async (remove = false) => {
    if (!selectedRow?.editable || !selectedRow.revision || editBusy) return;
    setEditBusy(true);
    setEditError(null);
    try {
      await onChangeRecord(
        {
          id: selectedRow.id,
          expectedRevision: selectedRow.revision,
          ...(!remove
            ? { statement: editText.trim(), occurrence: editWhen.trim() }
            : {}),
        },
        remove,
      );
      setEditing(false);
      setDeleting(false);
      if (remove) setSelected(null);
    } catch {
      setEditError("操作没有保存，请重试");
    } finally {
      setEditBusy(false);
    }
  };
  const key = useRef<string | null>(null);
  const reset = () => {
    setStatement("");
    setWhen("");
    key.current = null;
    setSaveError(null);
  };
  const close = () => {
    if (!saving) {
      reset();
      onAddOpenChange(false);
    }
  };
  const save = async () => {
    if (saving || !snapshot || !statement.trim()) return;
    setSaving(true);
    setSaveError(null);
    key.current ??= crypto.randomUUID();
    try {
      await onSaveRecord({
        idempotencyKey: key.current,
        kind: habitsOnly ? "lifestyle" : kind,
        statement: statement.trim(),
        occurrence: when.trim(),
      });
      reset();
      onAddOpenChange(false);
      setSubview(null);
      setSelected(null);
    } catch {
      setSaveError("记录没有保存，请重试。");
    } finally {
      setSaving(false);
    }
  };
  const rows =
    (habitsOnly
      ? snapshot?.records.filter((row) => row.label === "生活习惯")
      : snapshot?.records) ?? [];
  const count = habitsOnly ? snapshot?.habitCount : snapshot?.recordCount;
  const entries = rows.map((row) => ({
    id: `${row.kind}:${row.id}`,
    label: row.label,
    statement: row.text,
    occurrence: row.occurrence ?? "",
    recordedAt: row.observedAt,
    isCorrection: false,
  }));

  return (
    <PersonWindowFrame
      mobile={mobile}
      overlay={identityOverlay}
      category={category}
      label={getProfileCategoryMeta(category).regionLabel}
    >
      {category === "equipment" ? (
        <EquipmentCategory
          canEdit={Boolean(snapshot)}
          addOpen={addOpen}
          onAddOpenChange={onAddOpenChange}
          service={equipmentService}
          sandboxed
        />
      ) : category === "media" || category === "reports" ? (
        <LocalAttachmentCategory
          bridge={bridge}
          category={category}
          mobile={mobile}
          addOpen={addOpen}
          onAddOpenChange={onAddOpenChange}
        />
      ) : category === "memory" ? (
        <LocalNotesCategory
          bridge={bridge}
          kind="memory"
          addOpen={addOpen}
          onAddOpenChange={onAddOpenChange}
        />
      ) : subview && !addOpen ? (
        <div className="bc-person-category">
          <button
            type="button"
            className="bc-text-button"
            onClick={() => setSubview(null)}
          >
            返回身体记录
          </button>
          <LocalNotesCategory bridge={bridge} kind={subview} />
        </div>
      ) : selectedRow && !addOpen ? (
        <div className="bc-person-category bc-person-detail">
          <button
            type="button"
            className="bc-text-button"
            onClick={() => {
              setSelected(null);
              setEditError(null);
            }}
          >
            返回记录
          </button>
          <div className="bc-person-related">
            <span className="bc-person-chip">{selectedRow.label}</span>
          </div>
          <p className="bc-record-statement whitespace-pre-wrap">
            {selectedRow.text}
          </p>
          <p className="bc-person-day-label">
            {selectedRow.occurrence ||
              formatInstantInZone(selectedRow.observedAt, zone) ||
              "时间未说明"}
          </p>
          {selectedRow.editable && (
            <div className="bc-record-actions">
              <button
                type="button"
                className="bc-button"
                onClick={() => {
                  setEditText(selectedRow.text);
                  setEditWhen(selectedRow.occurrence ?? "");
                  setEditError(null);
                  setEditing(true);
                }}
              >
                更正记录
              </button>
              <button
                type="button"
                className="bc-button"
                onClick={() => {
                  setEditError(null);
                  setDeleting(true);
                }}
              >
                删除记录
              </button>
            </div>
          )}
          {!selectedRow.editable && (
            <p className="bc-person-day-label">
              此记录由其他来源管理，仅供查看。
            </p>
          )}
          <PersonFormDialog
            sandboxed
            open={editing}
            onOpenChange={(v) => {
              if (!v && !editBusy) setEditing(false);
            }}
            title="更正记录"
            submitLabel="保存"
            submitting={editBusy}
            canSubmit={Boolean(editText.trim())}
            error={editError}
            onSubmit={() => void mutateSelected()}
          >
            <label className="bc-form-dialog-field">
              你的描述
              <Textarea
                value={editText}
                maxLength={2000}
                onChange={(e) => setEditText(e.target.value)}
              />
            </label>
            <label className="bc-form-dialog-field">
              发生时间
              <Input
                value={editWhen}
                maxLength={500}
                onChange={(e) => setEditWhen(e.target.value)}
              />
            </label>
          </PersonFormDialog>
          {deleting && (
            <PersonConfirmDialog
              open
              onOpenChange={(v) => {
                if (!v && !editBusy) setDeleting(false);
              }}
              title="删除这条本地记录？"
              description="此操作仅删除本人手动添加的记录，不能撤销。"
              confirmLabel="删除"
              working={editBusy}
              error={editError}
              onConfirm={() => void mutateSelected(true)}
            />
          )}
        </div>
      ) : (
        <div ref={themeAnchor} className="bc-person-category bc-person-records">
          {query.isPending && <BodyFactRecordsLoading />}
          {query.isError && (
            <PersonDataError
              message="个人档案读取失败"
              onRetry={() => void query.refetch()}
            />
          )}
          {snapshot && (
            <>
              {category === "records" && snapshot.profile && (
                <div className="bc-person-related">
                  <span className="bc-person-related-label">基础资料</span>
                  {snapshot.profile.birthDate && (
                    <span className="bc-person-chip">
                      出生日期 {snapshot.profile.birthDate}
                    </span>
                  )}
                  {snapshot.profile.gender && (
                    <span className="bc-person-chip">
                      {
                        { male: "男", female: "女", other: "其他", "": "" }[
                          snapshot.profile.gender
                        ]
                      }
                    </span>
                  )}
                  <button
                    className="bc-person-chip bc-person-chip-link"
                    type="button"
                    onClick={onEdit}
                  >
                    编辑资料
                  </button>
                </div>
              )}
              {!habitsOnly && (
                <div className="bc-person-related">
                  <button
                    className="bc-person-chip bc-person-chip-link"
                    type="button"
                    onClick={() => setSubview("episode")}
                  >
                    经历
                  </button>
                  <button
                    className="bc-person-chip bc-person-chip-link"
                    type="button"
                    onClick={() => setSubview("hypothesis")}
                  >
                    我的猜测
                  </button>
                </div>
              )}
              {entries.length ? (
                <>
                  <div className="bc-person-listbar">
                    <span className="bc-person-count">{count} 条</span>
                  </div>
                  <BodyFactRecordList
                    rows={entries}
                    habitsOnly={habitsOnly}
                    displayZone={zone}
                    now={new Date()}
                    onSelect={(id) => {
                      setSelected(id);
                      setEditError(null);
                    }}
                    rowMeta={(row) => {
                      const time = formatInstantInZone(row.recordedAt, zone);
                      return row.occurrence
                        ? `发生：${row.occurrence}${time ? ` · 记录 ${time}` : ""}`
                        : time
                          ? `时间：${time}`
                          : "时间未说明";
                    }}
                  />
                </>
              ) : (count ?? 0) > 0 ? (
                <p role="status" className="bc-person-loading">
                  最近的记录未包含此分类，已有记录未丢失。
                </p>
              ) : (
                <BodyFactRecordsEmpty
                  habitsOnly={habitsOnly}
                  notice={null}
                  embedded
                />
              )}
              {(count ?? 0) > entries.length && (
                <p className="bc-person-day-label">仅显示最近的记录</p>
              )}
              <BodyFactRecordsAddDialog
                open={addOpen}
                sandboxed
                habitsOnly={habitsOnly}
                kind={kind}
                statement={statement}
                when={when}
                saving={saving}
                blocked={query.isError || query.isPending}
                saveError={saveError}
                dialogClassName={`${themeClass()} bc-account-dialog bc-form-dialog`}
                onKindChange={(v) => {
                  setKind(v);
                  key.current = null;
                }}
                onStatementChange={(v) => {
                  setStatement(v);
                  key.current = null;
                }}
                onWhenChange={(v) => {
                  setWhen(v);
                  key.current = null;
                }}
                onSubmit={() => void save()}
                onDismiss={close}
                onRequestClose={close}
              />
            </>
          )}
        </div>
      )}
    </PersonWindowFrame>
  );
}

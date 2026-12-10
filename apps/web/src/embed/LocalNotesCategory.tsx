import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Brain, FileText, Pencil, Trash2 } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { Textarea } from "@/components/ui/textarea";
import { PersonFormDialog } from "@/features/body-canvas/windows/person/PersonFormDialog";
import { PersonConfirmDialog } from "@/features/body-canvas/windows/person/PersonConfirmDialog";
import { PersonDataError } from "@/features/body-canvas/windows/person/categories/PersonDataError";
import type { EmbedBridge, LocalNote, LocalNoteKind } from "./bridge";

const LABELS = {
  memory: "本地记忆",
  hypothesis: "我的猜测",
  episode: "经历笔记",
} as const;
/** Explicit manual notes, not the standalone app's AI-generated episodic ledger. */
export function LocalNotesCategory({
  bridge,
  kind,
  addOpen = false,
  onAddOpenChange,
}: {
  bridge: EmbedBridge;
  kind: LocalNoteKind;
  addOpen?: boolean;
  onAddOpenChange?: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const queryKey = ["bodysense", "local-notes", kind];
  const query = useQuery({
    queryKey,
    queryFn: () => bridge.listLocalNotes(kind),
  });
  const [localAdd, setLocalAdd] = useState(false);
  const [editing, setEditing] = useState<LocalNote | null>(null);
  const [removing, setRemoving] = useState<LocalNote | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const retry = useRef<string | null>(null);
  const label = LABELS[kind];
  const open = addOpen || localAdd || Boolean(editing);
  const close = () => {
    if (busy) return;
    setEditing(null);
    setLocalAdd(false);
    setValue("");
    setError(null);
    retry.current = null;
    onAddOpenChange?.(false);
  };
  const refresh = () => client.invalidateQueries({ queryKey });
  const save = async () => {
    if (busy || !value.trim()) return;
    setBusy(true);
    setError(null);
    retry.current ??= crypto.randomUUID();
    try {
      await bridge.saveLocalNote(
        kind,
        value.trim(),
        retry.current,
        editing ?? undefined,
      );
      await refresh();
      setEditing(null);
      setLocalAdd(false);
      setValue("");
      retry.current = null;
      onAddOpenChange?.(false);
    } catch {
      setError("笔记没有保存，请重试");
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!removing || busy) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.removeLocalNote(removing);
      await refresh();
      setRemoving(null);
    } catch {
      setError("笔记没有删除，请重试");
    } finally {
      setBusy(false);
    }
  };
  if (query.isPending)
    return (
      <p role="status" className="bc-person-loading">
        正在读取{label}
      </p>
    );
  if (query.isError)
    return (
      <PersonDataError
        message={`${label}读取失败`}
        onRetry={() => void query.refetch()}
      />
    );
  const Icon = kind === "memory" ? Brain : FileText;
  return (
    <div className="bc-person-category">
      <div className="bc-person-listbar">
        <span className="bc-person-day-label">
          {kind === "memory"
            ? "手动保存的本地记忆，不会自动生成或用于诊断"
            : kind === "hypothesis"
              ? "仅供本人记录，不代表已确诊"
              : "手动记录的经历，尚未关联临床记录"}
        </span>
        {!onAddOpenChange && (
          <button
            type="button"
            className="bc-button"
            onClick={() => {
              setValue("");
              setLocalAdd(true);
            }}
          >
            添加{label}
          </button>
        )}
      </div>
      {query.data.length === 0 ? (
        <EmptyState
          className="min-h-[300px]"
          icon={<Icon size={24} />}
          title={`还没有${label}`}
          description="使用添加按钮保存自己的内容"
        />
      ) : (
        <ul className="bc-person-equipment bc-person-notes">
          {query.data.map((n) => (
            <li key={n.id}>
              <div className="bc-person-equipment-head">
                <span className="bc-person-equipment-symbol">
                  <Icon size={20} />
                </span>
                <button
                  type="button"
                  className="bc-icon-button"
                  aria-label={`编辑${label}：${n.content.slice(0, 12)}`}
                  onClick={() => {
                    setValue(n.content);
                    setEditing(n);
                    setError(null);
                  }}
                >
                  <Pencil size={16} />
                </button>
                <button
                  type="button"
                  className="bc-icon-button"
                  aria-label={`删除${label}：${n.content.slice(0, 12)}`}
                  onClick={() => {
                    setError(null);
                    setRemoving(n);
                  }}
                >
                  <Trash2 size={16} />
                </button>
              </div>
              <p className="bc-person-note-text">{n.content}</p>
              <p className="bc-person-note-meta">{n.createdAt.slice(0, 10)}</p>
            </li>
          ))}
        </ul>
      )}
      <PersonFormDialog
        sandboxed
        open={open}
        onOpenChange={(v) => {
          if (!v) close();
        }}
        title={`${editing ? "编辑" : "添加"}${label}`}
        submitLabel="保存"
        submitting={busy}
        canSubmit={Boolean(value.trim())}
        error={error}
        onSubmit={() => void save()}
      >
        <label className="bc-form-dialog-field">
          内容
          <Textarea
            value={value}
            maxLength={2000}
            rows={5}
            onChange={(e) => {
              setValue(e.target.value);
              retry.current = null;
            }}
          />
        </label>
      </PersonFormDialog>
      {removing && (
        <PersonConfirmDialog
          open
          onOpenChange={(v) => {
            if (!v && !busy) setRemoving(null);
          }}
          title={`删除${label}？`}
          description="此操作只移除本地笔记，不影响其他记录。"
          confirmLabel="删除"
          working={busy}
          error={error}
          onConfirm={() => void remove()}
        />
      )}
    </div>
  );
}

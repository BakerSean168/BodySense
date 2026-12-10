import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { UploadsCategory } from "@/features/body-canvas/windows/person/categories/UploadsCategory";
import { PersonDataError } from "@/features/body-canvas/windows/person/categories/PersonDataError";
import { PersonConfirmDialog } from "@/features/body-canvas/windows/person/PersonConfirmDialog";
import {
  formatFileSize,
  type ProfileUploadLike,
} from "@/features/body-canvas/model/profileCategories";
import type { EmbedBridge, LocalAttachment } from "./bridge";

export function LocalAttachmentCategory({
  bridge,
  category,
  addOpen = false,
  onAddOpenChange,
  inline = false,
  mobile = false,
}: {
  bridge: EmbedBridge;
  category: "media" | "reports";
  addOpen?: boolean;
  onAddOpenChange?: (open: boolean) => void;
  inline?: boolean;
  mobile?: boolean;
}) {
  const client = useQueryClient();
  const queryKey = ["bodysense", "local-attachments", category];
  const list = useQuery({
    queryKey,
    queryFn: () => bridge.listLocalAttachments(category),
  });
  const [adding, setAdding] = useState(false);
  const [preview, setPreview] = useState<LocalAttachment | null>(null);
  const [removing, setRemoving] = useState<LocalAttachment | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const retryKey = useRef<{ file: File; key: string } | null>(null);
  const content = useQuery({
    queryKey: ["bodysense", "local-attachment-content", preview?.id],
    queryFn: () => bridge.readLocalAttachment(preview!.id),
    enabled: Boolean(preview && preview.mime_type !== "application/pdf"),
    gcTime: 0,
  });
  const get = (upload: ProfileUploadLike) =>
    list.data?.find((a) => a.id === upload.id) ?? null;
  const upload = async (file: File) => {
    if (retryKey.current?.file !== file)
      retryKey.current = { file, key: crypto.randomUUID() };
    await bridge.addLocalAttachment(category, file, retryKey.current.key);
    retryKey.current = null;
    await client.invalidateQueries({ queryKey });
  };
  const remove = async () => {
    if (!removing || busy) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.removeLocalAttachment(removing);
      client.removeQueries({
        queryKey: ["bodysense", "local-attachment-content", removing.id],
      });
      await client.invalidateQueries({ queryKey });
      setRemoving(null);
    } catch {
      setError("文件没有删除，请重试");
    } finally {
      setBusy(false);
    }
  };
  if (list.isPending)
    return (
      <p role="status" className="bc-person-loading">
        正在读取文件
      </p>
    );
  if (list.isError)
    return (
      <PersonDataError
        message="文件读取失败"
        onRetry={() => void list.refetch()}
      />
    );
  return (
    <>
      {inline && (
        <div className="bc-person-listbar">
          <strong>{category === "reports" ? "体检报告" : "体态照片"}</strong>
          <button
            type="button"
            className="bc-button"
            onClick={() => setAdding(true)}
          >
            {category === "reports" ? "上传报告" : "上传照片"}
          </button>
        </div>
      )}
      <p className="bc-person-day-label">
        仅本地存储 · 单个文件不超过 4 MB · 暂不自动识别
      </p>
      <UploadsCategory
        uploads={list.data}
        category={category}
        mobile={mobile}
        addOpen={inline ? adding : addOpen}
        onAddOpenChange={inline ? setAdding : onAddOpenChange}
        local={{
          upload,
          open: (item) => setPreview(get(item)),
          remove: (item) => {
            setError(null);
            setRemoving(get(item));
          },
        }}
      />
      {preview && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPreview(null);
          }}
        >
          <DialogContent className="body-canvas-theme sm:max-w-xl max-h-[90dvh] overflow-auto">
            <DialogTitle>{preview.original_name}</DialogTitle>
            <p className="bc-person-day-label">
              {formatFileSize(preview.file_size)} ·{" "}
              {preview.created_at.slice(0, 10)}
            </p>
            {preview.mime_type === "application/pdf" ? (
              <p>PDF 原件已保存在本地。此版本尚未提供 PDF 内嵌阅读或导出。</p>
            ) : content.isPending ? (
              <p role="status">正在读取图片</p>
            ) : content.isError ? (
              <PersonDataError
                message="图片读取失败"
                onRetry={() => void content.refetch()}
              />
            ) : (
              <img
                className="max-h-[68dvh] w-full object-contain"
                alt={preview.original_name}
                src={`data:${preview.mime_type};base64,${content.data}`}
              />
            )}
          </DialogContent>
        </Dialog>
      )}
      {removing && (
        <PersonConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setRemoving(null);
          }}
          title="删除本地文件？"
          description={`将移除“${removing.original_name}”的本地原件，不会删除其他身体记录。`}
          confirmLabel="删除"
          working={busy}
          error={error}
          onConfirm={() => void remove()}
        />
      )}
    </>
  );
}

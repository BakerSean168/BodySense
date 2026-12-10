import { useEffect, useRef, useState } from "react";
import {
  FileText,
  Image as ImageIcon,
  LoaderCircle,
  RotateCcw,
  X,
} from "lucide-react";
import { useUploadStore } from "@/stores/uploadStore";
import {
  formatFileSize,
  selectUploadsByCategory,
  type ProfileUploadLike,
} from "../../../model/profileCategories";
import { PersonAssetDeletion } from "./asset-deletion/PersonAssetDeletion";
import { PersonMediaGrid } from "./PersonMediaGrid";
import { EmptyState } from "@/components/ui/EmptyState";
import { ReportCard } from "./ReportCard";
import { IconTip } from "@/components/ui/tooltip";

export function UploadsCategory({
  uploads,
  category,
  mobile = false,
  addOpen = false,
  onAddOpenChange,
  local,
}: {
  uploads: readonly ProfileUploadLike[];
  category: "media" | "reports";
  mobile?: boolean;
  /** The window header "+" opens the file picker. */
  addOpen?: boolean;
  onAddOpenChange?: (open: boolean) => void;
  local?: {
    upload: (file: File) => Promise<void>;
    open: (upload: ProfileUploadLike) => void;
    remove: (upload: ProfileUploadLike) => void;
  };
}) {
  const items = selectUploadsByCategory(uploads, category);
  const uploadFile = useUploadStore((state) => state.uploadFile);
  const forgetUpload = useUploadStore((state) => state.forgetUpload);
  // Penpot Assets scenes replace the list while one file is being deleted.
  const [deleting, setDeleting] = useState<ProfileUploadLike | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [failed, setFailed] = useState<{
    name: string;
    size: number;
    at: Date;
  } | null>(null);
  // Penpot "Media · Upload failed" keeps the file name and offers a retry.
  const lastFile = useRef<File | null>(null);
  const send = async (file: File) => {
    lastFile.current = file;
    setUploading(true);
    setFailed(null);
    try {
      if (local) await local.upload(file);
      else
        await uploadFile(
          file,
          category === "reports" ? "report" : "consultation_photo",
        );
      lastFile.current = null;
    } catch {
      setFailed({ name: file.name, size: file.size, at: new Date() });
    } finally {
      setUploading(false);
    }
  };
  const picker = (
    /* U5 豁免：窗口「+」打开的系统文件对话框只能用原生 <input type="file">；
       控件 sr-only，不参与组件库表单样式。 */
    <input
      ref={inputRef}
      type="file"
      className="sr-only"
      tabIndex={-1}
      aria-hidden="true"
      accept={
        local
          ? category === "reports"
            ? "image/png,image/jpeg,image/webp,image/gif,application/pdf"
            : "image/png,image/jpeg,image/webp,image/gif"
          : category === "reports"
            ? "image/*,application/pdf"
            : "image/*"
      }
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void send(file);
      }}
    />
  );
  // The header "+" is a request, not a state: open the picker once, then
  // hand the request back (the click still carries user activation).
  useEffect(() => {
    if (!addOpen) return;
    onAddOpenChange?.(false);
    if (!uploading) inputRef.current?.click();
  }, [addOpen, onAddOpenChange, uploading]);
  const status = uploading ? (
    <p role="status" className="bc-person-upload-status">
      <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
      正在上传…
    </p>
  ) : failed ? (
    // Penpot "Media · Upload failed": a pink row above the grid with the
    // file, 上传失败, retry and dismiss.
    <div role="alert" className="bc-person-upload-failed">
      <span className="bc-person-upload-failed-thumb" aria-hidden="true" />
      <span className="bc-person-upload-failed-text">
        <strong>{failed.name}</strong>
        <span>
          {formatFileSize(failed.size)} ·{" "}
          {failed.at.toLocaleString("zh-CN", {
            month: "long",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })}
        </span>
      </span>
      <span className="bc-person-upload-failed-chip">上传失败</span>
      <IconTip label="重试">
        <button
          type="button"
          className="bc-icon-button"
          aria-label="重试"
          onClick={() => lastFile.current && void send(lastFile.current)}
        >
          <RotateCcw size={17} aria-hidden="true" />
        </button>
      </IconTip>
      <IconTip label="关闭">
        <button
          type="button"
          className="bc-icon-button"
          aria-label="关闭失败提示"
          onClick={() => {
            setFailed(null);
            lastFile.current = null;
          }}
        >
          <X size={17} aria-hidden="true" />
        </button>
      </IconTip>
    </div>
  ) : null;
  if (deleting && !local) {
    return (
      <PersonAssetDeletion
        upload={deleting}
        backLabel={category === "reports" ? "返回报告" : "返回媒体"}
        onBack={() => setDeleting(null)}
        onErased={(id) => {
          forgetUpload(id);
          setDeleting(null);
        }}
      />
    );
  }
  if (items.length === 0) {
    return (
      <>
        {picker}
        <EmptyState
          className="min-h-[300px]"
          icon={
            category === "reports" ? (
              <FileText size={24} />
            ) : (
              <ImageIcon size={24} />
            )
          }
          title={
            category === "reports"
              ? "还没有报告"
              : local
                ? "还没有照片"
                : "还没有照片或视频"
          }
          description={
            category === "reports"
              ? "体检、影像或化验报告"
              : local
                ? "身体照片（本地图片）"
                : "动作视频或身体照片"
          }
        />
        {status}
      </>
    );
  }
  return (
    <>
      {picker}
      {status}
      {category === "media" ? (
        <PersonMediaGrid
          uploads={items}
          initialLimit={mobile ? 6 : 8}
          onOpen={local?.open}
          onDelete={local?.remove}
        />
      ) : (
        <ul className="bc-person-reports">
          {items.map((upload) => (
            <ReportCard
              key={upload.id}
              upload={upload}
              onDelete={() =>
                local ? local.remove(upload) : setDeleting(upload)
              }
              onOpen={local ? () => local.open(upload) : undefined}
            />
          ))}
        </ul>
      )}
    </>
  );
}

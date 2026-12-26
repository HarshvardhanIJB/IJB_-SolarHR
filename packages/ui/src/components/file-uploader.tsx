'use client';

import {
  Camera,
  CheckCircle2,
  FileText,
  ImageUp,
  RotateCcw,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { matchesAccept } from '../lib/accept';
import { cn } from '../lib/cn';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';
import { Button, IconButton } from './button';
import { Dialog, DialogContent } from './dialog';
import { ProgressBar } from './progress';

export interface FileUploaderProps {
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  /** Offer camera capture (live preview on desktop, native camera on phones). */
  camera?: boolean;
  title?: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  className?: string | undefined;
  compact?: boolean;
  /**
   * Accessible name of the browse button where a page has several uploaders, e.g. "Choose file:
   * employee list". Start it with the button's visible words so voice control still finds it.
   */
  browseLabel?: string | undefined;
}

/** Drop zone + browse + camera. Keyboard: the zone is a button; Enter opens the file picker. */
export function FileUploader({
  onFiles,
  accept,
  multiple = false,
  camera = false,
  title,
  hint,
  disabled,
  className,
  compact,
  browseLabel,
}: FileUploaderProps) {
  const t = useUiT();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [rejected, setRejected] = useState<string | null>(null);

  const take = (files: File[]) => {
    setRejected(null);
    if (files.length) onFiles(files);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (disabled) return;
    // The picker applies `accept` itself; a drop does not, so it is applied here.
    const dropped = [...e.dataTransfer.files];
    const files = dropped.filter((f) => matchesAccept(f, accept));
    const bad = dropped.filter((f) => !files.includes(f));
    if (files.length) onFiles(multiple ? files : files.slice(0, 1));
    setRejected(bad.length ? bad.map((f) => f.name).join(', ') : null);
  };

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div
        onDragOver={(e) => {
          // Also when disabled: a drop nobody takes makes the browser open the file.
          e.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          'relative flex flex-col items-center justify-center gap-3 rounded-sheet border-[1.5px] border-dashed text-center transition-[background-color,border-color,transform] duration-200',
          compact ? 'px-4 py-5' : 'px-6 py-10',
          over
            ? 'scale-[1.01] border-accent bg-accent-soft'
            : 'border-border-strong bg-surface-2/40',
          disabled && 'cursor-not-allowed opacity-50',
        )}
      >
        <span
          className={cn(
            'grid place-items-center rounded-full bg-surface text-accent shadow-card',
            compact ? 'size-10' : 'size-12',
          )}
        >
          <Upload aria-hidden="true" className="size-5" />
        </span>
        <div>
          <p className="text-body font-medium">{title ?? t('upload.title')}</p>
          <p className="text-callout text-text-2">{hint ?? t('upload.hint')}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            leading={<ImageUp />}
            disabled={disabled}
            aria-label={browseLabel}
            onClick={() => input.current?.click()}
          >
            {t('upload.browse')}
          </Button>
          {camera && (
            <Button
              size="sm"
              variant="secondary"
              leading={<Camera />}
              disabled={disabled}
              onClick={() => setCameraOpen(true)}
            >
              {t('upload.camera')}
            </Button>
          )}
        </div>
        <input
          ref={input}
          id={inputId}
          type="file"
          aria-label={browseLabel ?? t('upload.browse')}
          className="sr-only"
          tabIndex={-1}
          accept={accept}
          multiple={multiple}
          disabled={disabled}
          onChange={(e) => {
            take([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </div>
      {rejected && (
        <p role="alert" className="text-callout text-negative-ink">
          {t('upload.notAccepted', { name: rejected })}
        </p>
      )}
      {camera && (
        <CameraCapture
          open={cameraOpen && !disabled}
          onOpenChange={setCameraOpen}
          onCapture={(f) => take([f])}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------- Camera capture */
export function CameraCapture({
  open,
  onOpenChange,
  onCapture,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCapture: (file: File) => void;
}) {
  const t = useUiT();
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const native = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    if (!open) return;
    setShot(null);
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(t('upload.cameraUnavailable'));
      return;
    }
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } }, audio: false })
      .then((s) => {
        if (cancelled) return s.getTracks().forEach((tr) => tr.stop());
        streamRef.current = s;
        if (video.current) video.current.srcObject = s;
      })
      .catch(() => setError(t('upload.cameraDenied')));
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    };
  }, [open, t]);

  const capture = () => {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d')?.drawImage(v, 0, 0);
    setShot(c.toDataURL('image/jpeg', 0.9));
  };

  const use = async () => {
    if (!shot) return;
    const blob = await (await fetch(shot)).blob();
    onCapture(new File([blob], `capture-${Date.now()}.jpg`, { type: 'image/jpeg' }));
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('upload.cameraTitle')}
        size="lg"
        footer={
          shot ? (
            <>
              <Button leading={<RotateCcw />} onClick={() => setShot(null)}>
                {t('upload.retake')}
              </Button>
              <Button variant="primary" onClick={use}>
                {t('upload.usePhoto')}
              </Button>
            </>
          ) : error ? (
            <Button variant="primary" onClick={() => native.current?.click()}>
              {t('upload.openCamera')}
            </Button>
          ) : (
            <Button variant="primary" leading={<Camera />} onClick={capture}>
              {t('upload.capture')}
            </Button>
          )
        }
      >
        <div className="relative aspect-[4/3] overflow-hidden rounded-card bg-text">
          {error ? (
            <p className="absolute inset-0 grid place-items-center p-6 text-center text-body text-bg">
              {error}
            </p>
          ) : shot ? (
            <img src={shot} alt={t('upload.preview')} className="size-full object-contain" />
          ) : (
            <video ref={video} autoPlay playsInline muted className="size-full object-cover" />
          )}
          {!error && !shot && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-[8%] rounded-card border-2 border-on-accent/70"
            />
          )}
        </div>
        <input
          ref={native}
          type="file"
          aria-label={t('upload.openCamera')}
          accept="image/*"
          capture="environment"
          className="sr-only"
          tabIndex={-1}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              onCapture(f);
              onOpenChange(false);
            }
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------------------- Upload list */
export interface UploadItem {
  id: string;
  name: string;
  /** Human size, e.g. "1.2 MB". */
  size?: string;
  status: 'uploading' | 'checking' | 'done' | 'error';
  /** 0–1 while uploading. */
  progress?: number;
  /** Status line (translated by caller). */
  message?: string;
  thumbnail?: string;
}

export function UploadList({
  items,
  onRemove,
  onRetry,
  className,
}: {
  items: UploadItem[];
  onRemove?: (id: string) => void;
  onRetry?: (id: string) => void;
  className?: string | undefined;
}) {
  const t = useUiT();
  const spring = usePreset('smooth');
  return (
    <ul className={cn('flex flex-col gap-2', className)} aria-live="polite">
      <AnimatePresence initial={false}>
        {items.map((it) => (
          <m.li
            key={it.id}
            layout
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={spring}
            className="flex items-center gap-3 rounded-card border border-border bg-surface p-3"
          >
            <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-control bg-surface-2 text-text-2">
              {it.thumbnail ? (
                <img src={it.thumbnail} alt="" className="size-full object-cover" />
              ) : (
                <FileText aria-hidden="true" className="size-5" />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-body font-medium">{it.name}</p>
              {it.status === 'uploading' ? (
                <ProgressBar
                  value={it.progress ?? 0}
                  label={t('upload.uploading', { name: it.name })}
                  className="mt-1.5"
                />
              ) : (
                <p
                  className={cn(
                    'flex items-center gap-1 text-callout',
                    it.status === 'done' && 'text-positive-ink',
                    it.status === 'error' && 'text-negative-ink',
                    it.status === 'checking' && 'text-text-2',
                  )}
                >
                  {it.status === 'done' && <CheckCircle2 aria-hidden="true" className="size-3.5" />}
                  {it.status === 'error' && <XCircle aria-hidden="true" className="size-3.5" />}
                  {it.message ??
                    (it.status === 'checking'
                      ? t('upload.checking')
                      : it.status === 'done'
                        ? t('upload.done')
                        : t('upload.failed'))}
                  {it.size && <span className="num text-text-2"> · {it.size}</span>}
                </p>
              )}
            </div>
            {it.status === 'error' && onRetry && (
              <IconButton
                size="sm"
                label={t('upload.retry')}
                icon={<RotateCcw />}
                onClick={() => onRetry(it.id)}
              />
            )}
            {onRemove && (
              <IconButton
                size="sm"
                label={t('upload.remove', { name: it.name })}
                icon={<X />}
                onClick={() => onRemove(it.id)}
              />
            )}
          </m.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}

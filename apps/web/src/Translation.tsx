import { Tooltip } from "@dakia/ui";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Languages } from "@dakia/ui/icons";
import type { Message, ModelJob } from "@dakia/api-types";
import { MailReader, remoteImageSources, sanitizeMail } from "@dakia/mail-renderer";
import { api } from "./api";
import { extraApi } from "./extra-api";
import { messageImagesKey } from "./messageContent";
import { ErrorNotice } from "./ui";
import { deviceTranslator, DeviceTranslationError, formatBytes, type DownloadProgress } from "./deviceTranslation";
import { useTranslationPolicy } from "./translationPolicy";
import "./translation.css";
import registry from "../../../workers/translation/models.json";
type Props = {
  message: Message;
  html: string;
  text: string;
  dark: boolean;
  detectedLanguage?: string | null;
  manualRequest?: number;
  alwaysLoadImages?: boolean;
  blockHiddenImages?: boolean;
  reloadingMessage?: boolean;
};
const languages = registry.models.filter(model => model.target === "en");
function sourceLanguage(value?: string | null) {
  if (!value || !/^[a-z]{2}(?:-|$)/i.test(value)) return null;
  try {
    const tag = new Intl.Locale(value);
    // A regional tag may use the base model. An explicit script must match
    // that model's default script, rather than silently translating another script.
    const model = languages.find(model => model.source === tag.language);
    if (!model || tag.script && tag.script !== new Intl.Locale(model.registrySource).maximize().script) return null;
    return model.source;
  } catch { return null; }
}
export function Translation(props: Props) {
  // Reset before paint, including same-ID body revisions and account switches.
  // A discarded child's async completion cannot update the new reader.
  const source = sourceLanguage(props.detectedLanguage);
  const [manuallyLoadImages, setManuallyLoadImages] = useState(false);
  const [scope, setScope] = useState({ account: props.message.account_id, id: props.message.id, html: props.html, text: props.text, source, revision: 0 });
  if (scope.account !== props.message.account_id || scope.id !== props.message.id || scope.html !== props.html || scope.text !== props.text || scope.source !== source) {
    if (scope.account !== props.message.account_id || scope.id !== props.message.id) setManuallyLoadImages(false);
    setScope({ account: props.message.account_id, id: props.message.id, html: props.html, text: props.text, source, revision: scope.revision + 1 });
  }
  return <TranslationBody key={scope.revision} {...props} source={source}
    manuallyLoadImages={manuallyLoadImages} onLoadImages={() => setManuallyLoadImages(true)} />;
}
function TranslationBody({
  message,
  html,
  text,
  dark,
  source,
  manualRequest = 0,
  alwaysLoadImages = true,
  blockHiddenImages = false,
  reloadingMessage = false,
  manuallyLoadImages,
  onLoadImages,
}: Props & { source: string | null; manuallyLoadImages: boolean; onLoadImages: () => void }) {
  const policy = useTranslationPolicy();
  const owner = useId();
  const controller = useRef<AbortController | null>(null);
  const translateButton = useRef<HTMLButtonElement>(null);
  const [deviceResult, setDeviceResult] = useState<{ html: string; text: string } | null>(null);
  const [download, setDownload] = useState<DownloadProgress | null>(null);
  useEffect(() => () => { controller.current?.abort(); controller.current = null; deviceTranslator.releaseOwner(owner); }, [owner]);
  useEffect(() => { controller.current?.abort(); controller.current = null; deviceTranslator.releaseOwner(owner); setDeviceResult(null); setJob(null); setShow(false); setBusy(false); setDownload(null); }, [policy.data?.mode, owner]);
  const sourceSelect = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (manualRequest) requestAnimationFrame(() => sourceSelect.current?.focus());
  }, [manualRequest]);
  const controls = !!source || manualRequest > 0;
  const [language, setLanguage] = useState(source || "");
  const [job, setJob] = useState<ModelJob | null>(null);
  const [show, setShow] = useState(false);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const progress = useQuery({
    queryKey: ["translation-job", message.account_id, job?.id],
    queryFn: () => extraApi.job(message.account_id, job!.id),
    enabled: !!job,
    refetchInterval: (q) =>
      ["pending", "running"].includes(q.state.data?.status || job?.status || "")
        ? 1500
        : false,
  });
  const current = progress.data || job;
  const translated = useQuery({
    queryKey: ["translated", message.account_id, message.id, language, job?.id],
    queryFn: () => extraApi.translation(message, language),
    enabled: current?.status === "succeeded",
  });
  const result = deviceResult || translated.data;
  const imageHtml = show && result ? result.html : html;
  const imageSources = useMemo(() => remoteImageSources(imageHtml, blockHiddenImages), [imageHtml, blockHiddenImages]);
  const allowImages = alwaysLoadImages || manuallyLoadImages;
  const imageKey = [...messageImagesKey(message.account_id, message.id), imageSources];
  const imageQuery = useQuery({
    queryKey: imageKey,
    enabled: allowImages && !reloadingMessage && imageSources.length > 0,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      // Let an immediately discarded mount/navigation abort before a tracking
      // image is requested, including React's development StrictMode probe.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      signal.throwIfAborted();
      // Load one bounded response at a time and display the images as they arrive.
      const loaded: Record<string, string> = {};
      for (const url of imageSources) {
        signal.throwIfAborted();
        try {
          loaded[url] = await api.loadImage(message, { url }, signal);
          client.setQueryData(imageKey, { ...loaded });
        } catch {
          signal.throwIfAborted();
        }
      }
      return loaded;
    },
  });
  const imageAccount = message.account_id;
  const imageMessage = message.id;
  useEffect(() => {
    if (!allowImages) void client.cancelQueries({ queryKey: messageImagesKey(imageAccount, imageMessage) });
  }, [allowImages, client, imageAccount, imageMessage]);
  const images = allowImages ? imageQuery.data : undefined;
  function cancel() {
    controller.current?.abort(); controller.current = null;
    setBusy(false); setDownload(null); setError(undefined);
    requestAnimationFrame(() => translateButton.current?.focus());
  }
  async function translate() {
    if (!language || busy || !policy.data || current?.status === "pending" || current?.status === "running") return;
    if (result) { setShow(!show); return; }
    const abort = new AbortController(); controller.current = abort;
    setBusy(true); setError(undefined);
    try {
      if (policy.data.mode !== "host") {
        try {
          const output = await deviceTranslator.translate(owner, language, html ? sanitizeMail(html) : text, Boolean(html), abort.signal, value => {
            if (controller.current === abort) setDownload(value);
          });
          if (controller.current !== abort) return;
          setDeviceResult(html ? { html: sanitizeMail(output), text: "" } : { html: "", text: output });
          setShow(true); return;
        } catch (error) {
          abort.signal.throwIfAborted();
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          if (policy.data.mode !== "automatic" || error instanceof DeviceTranslationError && !error.fallback) throw error;
          setDownload(null);
        }
      }
      abort.signal.throwIfAborted();
      const job = await extraApi.translate(message, language);
      if (controller.current === abort) { setJob(job); setShow(true); }
    } catch (error) {
      if (controller.current === abort && !abort.signal.aborted && !(error instanceof DOMException && error.name === "AbortError")) setError(error);
    } finally {
      if (controller.current === abort) { setBusy(false); setDownload(null); }
    }
  }
  return (
    <div className="translation">
      <div className="translation-tools">
        {imageSources.length > 0 && !allowImages && <Tooltip label="Load images"><button disabled={reloadingMessage} onClick={onLoadImages}>Load images</button></Tooltip>}
        {controls && <><Tooltip label="Translate from"><select ref={sourceSelect}
          aria-label="Translate from"
          value={language}
          disabled={
            busy ||
            current?.status === "running" ||
            current?.status === "pending"
          }
          onChange={(e) => {
            setLanguage(e.target.value);
            setJob(null);
            setDeviceResult(null);
            setShow(false);
          }}
        >
          <option value="" disabled>Select source language</option>
          {languages.map(({ source: value, sourceName: label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select></Tooltip>
        <Tooltip label={result ? show ? "Show original" : "Show translation" : "Translate to English"}><button ref={translateButton} aria-disabled={!language || busy || !policy.data || current?.status === "pending" || current?.status === "running"}
          onClick={() => void translate()}
        >
          <Languages size={15} />
          {result
            ? show
              ? "Show original"
              : "Show translation"
            : "Translate to English"}
        </button></Tooltip></>}
      </div>
      {busy && download && <div className="translation-download">
        <div className={`translation-progress-ring ${download.stage !== "downloading" ? "is-indeterminate" : ""}`} role="progressbar" aria-label={download.stage === "downloading" ? `Downloading ${languages.find(m => m.source === language)?.sourceName}` : "Preparing translation"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={download.stage === "downloading" && download.total > 0 ? Math.min(100, Math.round(download.downloaded / download.total * 100)) : undefined}>
          <svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="16" pathLength="100" /><circle className="translation-progress-value" cx="20" cy="20" r="16" pathLength="100" strokeDasharray="100" strokeDashoffset={download.stage === "downloading" && download.total ? 100 - download.downloaded / download.total * 100 : 70} /></svg>
        </div>
        <div className="translation-download-copy"><span role="status">{download.stage === "downloading" ? `Downloading ${languages.find(m => m.source === language)?.sourceName}` : download.stage === "preparing" ? "Preparing translation…" : "Translating…"}</span>{download.stage === "downloading" && <small>{formatBytes(download.downloaded)} of {formatBytes(download.total)}</small>}</div>
        <button aria-label="Cancel translation" onClick={cancel}>Cancel</button>
      </div>}
      {policy.isError && controls && <p role="alert">Could not load translation preferences. <button onClick={() => void policy.refetch()}>Retry</button></p>}
      <ErrorNotice error={error || progress.error || translated.error} />

      {current && ["pending", "running"].includes(current.status) && (
        <p role="status">
          {current.status === "pending"
            ? "Preparing translation…"
            : "Translating…"}
        </p>
      )}
      {current?.status === "failed" && (
        <p role="alert">Translation failed. Try again.</p>
      )}
      {show && result ? (
        <MailReader
          html={result.html}
          text={result.text}
          dark={dark}
          title="Translated message"
          images={images}
        />
      ) : (
        <MailReader html={html} text={text} dark={dark} images={images} />
      )}
    </div>
  );
}

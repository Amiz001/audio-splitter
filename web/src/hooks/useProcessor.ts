import { useEffect, useRef, useState } from "react";
import type { WorkerIn, WorkerOut } from "../worker/protocol";

type Job = {
  resolve: (message: WorkerOut) => void;
  reject: (error: Error) => void;
};

const STOPPED = "The audio worker stopped. Reload the page and try a shorter file.";

export function useProcessor() {
  const workerRef = useRef<Worker | null>(null);
  const jobsRef = useRef(new Map<string, Job>());
  const [progress, setProgress] = useState<{ ratio: number; label: string } | null>(null);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  function rejectAll(message: string) {
    for (const job of jobsRef.current.values()) job.reject(new Error(message));
    jobsRef.current.clear();
    setProgress(null);
  }

  function worker() {
    if (workerRef.current) return workerRef.current;
    const instance = new Worker(new URL("../worker/processor.ts", import.meta.url), { type: "module" });
    instance.onmessage = (event: MessageEvent<WorkerOut>) => {
      const data = event.data;
      if (data.type === "progress") {
        setProgress({ ratio: data.ratio, label: data.label });
        return;
      }
      const job = jobsRef.current.get(data.id);
      if (!job) return;
      jobsRef.current.delete(data.id);
      setProgress(null);
      if (data.type === "error") job.reject(new Error(data.message));
      else job.resolve(data);
    };
    instance.onerror = (event) => {
      workerRef.current = null;
      const detail = event.message?.split("\n")[0]?.trim();
      rejectAll(detail ? `${STOPPED} ${detail}` : STOPPED);
    };
    workerRef.current = instance;
    return instance;
  }

  function request(message: WorkerIn) {
    return new Promise<WorkerOut>((resolve, reject) => {
      jobsRef.current.set(message.id, { resolve, reject });
      const transfer = message.type === "analyze" ? [message.audio] : [];
      try {
        worker().postMessage(message, transfer);
      } catch (error) {
        jobsRef.current.delete(message.id);
        reject(error instanceof Error ? error : new Error(STOPPED));
      }
    });
  }

  return { request, progress };
}

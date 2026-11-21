'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { putToSignedUrl } from '../documents';
import type { CandidateCase, OnboardingOutputs, SectionView } from './hooks';

export type DocumentItemView = OnboardingOutputs['candidate']['document']['get'];

/** The part of a query result the screens use (the two providers build it from different calls). */
export interface QueryLike<T> {
  data: T | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: () => Promise<{ data: T | undefined }>;
}

/*
 * The sections are the same whether the candidate fills them or HR does it for them (assisted mode):
 * a screen takes its calls from this context, and the two providers below say which server calls
 * they are. The server decides what each of them may do; nothing here is a permission.
 */

export interface FlowUpload {
  key: string;
  file: File;
  onProgress: (fraction: number) => void;
}

export interface FlowApi {
  mode: 'candidate' | 'hr';
  caseId: string | null;
  today: string;
  useSection(key: string, enabled?: boolean): QueryLike<SectionView>;
  save(key: string, data: unknown): Promise<unknown>;
  submit(key: string): Promise<unknown>;
  useDocument(key: string): QueryLike<DocumentItemView>;
  upload(input: FlowUpload): Promise<void>;
  toFollow(key: string): Promise<{ dueDate: string }>;
  openDocument(key: string, documentId: string): Promise<string>;
  prepareForm(kind: FormKind): Promise<unknown>;
  previewForm(kind: FormKind): Promise<string>;
  formLink(kind: FormKind): Promise<string>;
  signForm?(kind: FormKind, signature: Signature): Promise<unknown>;
  recordPaper?(kind: FormKind): Promise<unknown>;
  taxAmounts?(): Promise<OnboardingOutputs['candidate']['taxAmounts']>;
  invalidate(): void;
}

export type FormKind =
  'pf_declaration' | 'pf_nomination' | 'gratuity_nomination' | 'esi_declaration';
export interface Signature {
  method: 'typed' | 'drawn';
  typedName?: string | undefined;
  drawnPng?: string | undefined;
  consentAccepted: true;
}

const FlowContext = createContext<FlowApi | null>(null);

export function useFlow(): FlowApi {
  const api = useContext(FlowContext);
  if (!api) throw new Error('useFlow needs a FlowProvider above it.');
  return api;
}

export function FlowProvider({ api, children }: { api: FlowApi; children: ReactNode }) {
  return <FlowContext.Provider value={api}>{children}</FlowContext.Provider>;
}

/** The candidate's own calls. */
export function useCandidateFlow(view: CandidateCase): FlowApi {
  const utils = trpc.useUtils();
  const save = trpc.onboarding.candidate.save.useMutation();
  const submit = trpc.onboarding.candidate.submit.useMutation();
  const request = trpc.onboarding.candidate.document.requestUpload.useMutation();
  const complete = trpc.onboarding.candidate.document.completeUpload.useMutation();
  const link = trpc.onboarding.candidate.document.link.useMutation();
  const toFollow = trpc.onboarding.candidate.document.toFollow.useMutation();
  const prepare = trpc.onboarding.candidate.form.prepare.useMutation();
  const preview = trpc.onboarding.candidate.form.preview.useMutation();
  const sign = trpc.onboarding.candidate.form.sign.useMutation();
  const formLink = trpc.onboarding.candidate.form.link.useMutation();
  const tax = trpc.onboarding.candidate.taxAmounts.useMutation();
  const invalidate = () => void utils.onboarding.candidate.invalidate();
  return {
    mode: 'candidate',
    caseId: view.caseId,
    today: view.today,
    useSection: (key, enabled = true) => {
      const q = trpc.onboarding.candidate.section.useQuery({ key }, { retry: false, enabled });
      return {
        data: q.data,
        isLoading: q.isLoading,
        isError: q.isError,
        refetch: async () => ({ data: (await q.refetch()).data }),
      };
    },
    save: async (key, data) => {
      const result = await save.mutateAsync({ key, data });
      invalidate();
      return result;
    },
    submit: async (key) => {
      const result = await submit.mutateAsync({ key });
      invalidate();
      return result;
    },
    useDocument: (key) => {
      const q = trpc.onboarding.candidate.document.get.useQuery({ key }, { retry: false });
      return {
        data: q.data,
        isLoading: q.isLoading,
        isError: q.isError,
        refetch: async () => ({ data: (await q.refetch()).data }),
      };
    },
    upload: async ({ key, file, onProgress }) => {
      const ticket = await request.mutateAsync({
        key,
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, onProgress);
      await complete.mutateAsync({ key, intentId: ticket.intentId });
      invalidate();
    },
    toFollow: async (key) => {
      const result = await toFollow.mutateAsync({ key });
      invalidate();
      return result;
    },
    openDocument: async (key, documentId) => (await link.mutateAsync({ key, documentId })).url,
    prepareForm: async (kind) => {
      const result = await prepare.mutateAsync({ kind });
      invalidate();
      return result;
    },
    previewForm: async (kind) => (await preview.mutateAsync({ kind })).html,
    signForm: async (kind, signature) => {
      const result = await sign.mutateAsync({ kind, signature });
      invalidate();
      return result;
    },
    formLink: async (kind) => (await formLink.mutateAsync({ kind })).url,
    taxAmounts: () => tax.mutateAsync(),
    invalidate,
  };
}

/** HR filling a case on the candidate's behalf. */
export function useAssistedFlow(caseId: string, today: string): FlowApi {
  const utils = trpc.useUtils();
  const save = trpc.onboarding.assisted.save.useMutation();
  const submit = trpc.onboarding.assisted.submit.useMutation();
  const request = trpc.onboarding.assisted.requestUpload.useMutation();
  const complete = trpc.onboarding.assisted.completeUpload.useMutation();
  const link = trpc.onboarding.documentLink.useMutation();
  const toFollow = trpc.onboarding.assisted.toFollow.useMutation();
  const prepare = trpc.onboarding.assisted.prepareForm.useMutation();
  const preview = trpc.onboarding.formPreview.useMutation();
  const paper = trpc.onboarding.assisted.recordPaperForm.useMutation();
  const formLink = trpc.onboarding.formLink.useMutation();
  const invalidate = () => {
    void utils.onboarding.invalidate();
  };
  return {
    mode: 'hr',
    caseId,
    today,
    // The desk's item read carries the section as the candidate would see it (amounts stay masked).
    useSection: (key, enabled = true) => {
      const q = trpc.onboarding.item.useQuery({ caseId, key }, { retry: false, enabled });
      return {
        data: (q.data?.section ?? undefined) as SectionView | undefined,
        isLoading: q.isLoading,
        isError: q.isError,
        refetch: async () => ({
          data: ((await q.refetch()).data?.section ?? undefined) as SectionView | undefined,
        }),
      };
    },
    save: async (key, data) => {
      const result = await save.mutateAsync({ caseId, key, data });
      invalidate();
      return result;
    },
    submit: async (key) => {
      const result = await submit.mutateAsync({ caseId, key });
      invalidate();
      return result;
    },
    useDocument: (key) => {
      const q = trpc.onboarding.item.useQuery({ caseId, key }, { retry: false });
      const type = trpc.onboarding.assisted.uploadType.useQuery({ caseId, key }, { retry: false });
      return {
        data:
          q.data && type.data
            ? ({
                item: undefined,
                type: type.data,
                files: q.data.files,
                originalRequired: false,
              } as unknown as DocumentItemView)
            : undefined,
        isLoading: q.isLoading || type.isLoading,
        isError: q.isError,
        refetch: async () => {
          const next = await q.refetch();
          return {
            data:
              next.data && type.data
                ? ({
                    item: undefined,
                    type: type.data,
                    files: next.data.files,
                    originalRequired: false,
                  } as unknown as DocumentItemView)
                : undefined,
          };
        },
      };
    },
    upload: async ({ key, file, onProgress }) => {
      const ticket = await request.mutateAsync({
        caseId,
        key,
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, onProgress);
      await complete.mutateAsync({ caseId, key, intentId: ticket.intentId });
      invalidate();
    },
    toFollow: async (key) => {
      const result = await toFollow.mutateAsync({ caseId, key });
      invalidate();
      return result;
    },
    openDocument: async (key, documentId) =>
      (await link.mutateAsync({ caseId, key, documentId })).url,
    prepareForm: async (kind) => {
      const result = await prepare.mutateAsync({ caseId, kind });
      invalidate();
      return result;
    },
    previewForm: async (kind) => (await preview.mutateAsync({ caseId, kind })).html,
    formLink: async (kind) => (await formLink.mutateAsync({ caseId, kind })).url,
    recordPaper: async (kind) => {
      const result = await paper.mutateAsync({ caseId, kind });
      invalidate();
      return result;
    },
    invalidate,
  };
}

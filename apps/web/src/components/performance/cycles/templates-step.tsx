'use client';

import { Banner, Button, ConfirmDialog, EmptyState, toast } from '@solarhr/ui';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';
import type { CycleOptions, TemplateView } from './model';
import { TemplateCard } from './template-card';
import { TemplateEditor } from './template-editor';

/**
 * Step 3: a template per group of grades. The cycle starts with one for everyone; more can be
 * added for grades that are asked different things. They are saved one at a time and cannot change
 * once the cycle is open.
 */
export function TemplatesStep({
  cycleId,
  templates,
  options,
  onChanged,
  onEditing,
}: {
  cycleId: string;
  templates: TemplateView[];
  options: CycleOptions | undefined;
  /** A template was saved or deleted: the cycle and the population preview must be read again. */
  onChanged: () => void;
  /** Tells the wizard that an editor is open (it waits for the editor before moving on). */
  onEditing: (editing: boolean) => void;
}) {
  const t = useTranslations('performanceCycles.templates');
  const errorText = useErrorText();
  const [editing, setEditing] = useState<TemplateView | 'new' | null>(null);
  const [removing, setRemoving] = useState<TemplateView | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const remove = trpc.performance.cycles.deleteTemplate.useMutation({
    onSuccess: () => {
      toast({ title: t('deleted'), tone: 'positive' });
      setRemoving(null);
      onChanged();
    },
    onError: (error) => {
      setRemoving(null);
      setFailure(errorText(error));
    },
  });

  const open = (next: TemplateView | 'new' | null) => {
    setEditing(next);
    onEditing(next !== null);
  };

  const editedId = editing && editing !== 'new' ? editing.id : null;
  const takenGradeIds = templates.filter((x) => x.id !== editedId).flatMap((x) => x.gradeIds);
  const base = templates.find((x) => x.gradeIds.length === 0) ?? templates[0] ?? null;

  return (
    <div className="flex flex-col gap-6" data-testid="wizard-templates">
      <div>
        <h2 className="text-title-2">{t('title')}</h2>
        <p className="mt-1 text-body text-text-2">{t('intro')}</p>
      </div>
      {failure && <Banner tone="negative" title={failure} />}

      {editing ? (
        <TemplateEditor
          key={editedId ?? 'new'}
          cycleId={cycleId}
          template={editing === 'new' ? null : editing}
          base={base}
          options={options}
          takenGradeIds={takenGradeIds}
          onCancel={() => open(null)}
          onSaved={() => {
            open(null);
            onChanged();
          }}
        />
      ) : (
        <>
          {templates.length === 0 ? (
            <EmptyState
              compact
              illustration="documents"
              title={t('noTemplates')}
              description={t('noTemplatesText')}
            />
          ) : (
            <ul className="flex flex-col gap-3" aria-label={t('listLabel')}>
              {templates.map((template) => (
                <li key={template.id}>
                  <TemplateCard
                    template={template}
                    options={options}
                    actions={
                      <>
                        <Button
                          size="sm"
                          leading={<Pencil />}
                          onClick={() => open(template)}
                          data-testid="edit-template"
                        >
                          {t('edit')}
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          leading={<Trash2 />}
                          onClick={() => setRemoving(template)}
                          data-testid="delete-template"
                        >
                          {t('delete')}
                        </Button>
                      </>
                    }
                  />
                </li>
              ))}
            </ul>
          )}
          <div>
            <Button leading={<Plus />} onClick={() => open('new')} data-testid="add-template">
              {t('add')}
            </Button>
          </div>
        </>
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next) setRemoving(null);
        }}
        title={t('deleteTitle')}
        description={t('deleteText', { name: removing?.name ?? '' })}
        confirmLabel={t('deleteConfirm')}
        destructive
        onConfirm={() => {
          if (removing) remove.mutate({ id: removing.id });
        }}
      />
    </div>
  );
}

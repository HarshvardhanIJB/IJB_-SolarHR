'use client';

import { Button, Checkbox, Field, Input, SegmentedControl } from '@solarhr/ui';
import { useRef, useState } from 'react';
import { SignaturePad, type SignaturePadHandle } from '../offers/signature-pad';
import { useSignatureMethods } from '../signature-methods';
import { useT } from './hooks';

export interface Signature {
  method: 'typed' | 'drawn';
  typedName?: string | null;
  drawnPng?: string | null;
  consentAccepted: true;
}

/**
 * The signature of a policy or a report: a typed name or a drawn signature and the agreement to sign
 * electronically. Core's e-signature takes the signer from the session, so only the signed-in person can.
 */
export function SignBox({
  busy,
  onSign,
  testId,
}: {
  busy: boolean;
  onSign: (signature: Signature) => void;
  testId: string;
}) {
  const t = useT('sign');
  const { method, setMethod, offered } = useSignatureMethods();
  const [name, setName] = useState('');
  const [agree, setAgree] = useState(false);
  const [ink, setInk] = useState(false);
  const pad = useRef<SignaturePadHandle>(null);
  const ok = method === 'typed' ? name.trim().length >= 2 && agree : ink && agree;
  return (
    <div className="flex flex-col gap-4" data-testid={testId}>
      {offered.length > 1 && (
        <SegmentedControl
          aria-label={t('method')}
          value={method}
          onValueChange={setMethod}
          options={offered.map((value) => ({ value, label: t(value) }))}
          fullWidth
        />
      )}
      {method === 'typed' ? (
        <Field label={t('typedLabel')} hint={t('typedHint')}>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            boxClassName="h-12 text-body"
            data-testid="typed-name"
            autoComplete="off"
          />
        </Field>
      ) : (
        <SignaturePad
          label={t('drawLabel')}
          clearLabel={t('clear')}
          hint={t('drawHint')}
          onChange={setInk}
          handle={pad}
        />
      )}
      <Checkbox
        checked={agree}
        onCheckedChange={(v) => setAgree(v === true)}
        label={t('agree')}
        data-testid="sign-agree"
      />
      <Button
        variant="primary"
        loading={busy}
        disabled={!ok}
        data-testid="sign-submit"
        onClick={() =>
          onSign(
            method === 'typed'
              ? { method, typedName: name.trim(), consentAccepted: true }
              : { method, drawnPng: pad.current?.toPngBase64() ?? null, consentAccepted: true },
          )
        }
      >
        {t('sign')}
      </Button>
    </div>
  );
}

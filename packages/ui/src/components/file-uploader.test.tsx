import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import { FileUploader, type FileUploaderProps } from './file-uploader';

function render(props: Partial<FileUploaderProps>): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={{ ui: en }} timeZone="Asia/Kolkata">
      <FileUploader onFiles={() => {}} {...props} />
    </NextIntlClientProvider>,
  );
}

describe('FileUploader', () => {
  it('turns off the button and the input themselves when disabled', () => {
    const html = render({ disabled: true });
    expect(/<button[^>]*\sdisabled=""/.test(html)).toBe(true);
    expect(/<input[^>]*\sdisabled=""/.test(html)).toBe(true);
  });
  it('takes a name for the browse button from the page', () => {
    const html = render({ browseLabel: 'Choose file: employee list' });
    expect(/<button[^>]*aria-label="Choose file: employee list"/.test(html)).toBe(true);
  });
});

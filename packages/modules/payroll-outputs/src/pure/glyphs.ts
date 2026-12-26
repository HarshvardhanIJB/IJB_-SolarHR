/*
 * How wide text prints, in the font the PDF renderer embeds (Inter, with figures of one width as
 * the page sets them). Measured with that Chromium and those font files at 100 px, in thousandths
 * of the type size, for the characters from space to tilde, then those in EXTRA. A letter with an
 * accent is as wide as the letter; anything not listed is taken as a full em, so a column can only
 * be given more room than it needs, never less.
 */

const EXTRA = '₹’‘“”–—…·−';
const REGULAR =
  '269 288 466 634 642 982 645 300 391 391 649 649 269 649 269 361 649 649 649 649 649 649 649 649 649 649 269 269 649 649 649 512 966 705 655 731 722 602 591 747 744 269 571 672 566 904 754 765 639 765 644 642 646 745 705 1010 683 679 629 391 313 391 472 457 323 562 613 572 613 584 333 614 592 243 243 549 243 876 591 600 613 613 392 528 328 592 563 819 546 563 553 391 333 391 649 520 261 261 441 441 500 1000 865 289 649';
const BOLD =
  '269 338 552 649 655 1016 672 339 391 391 647 647 269 647 269 389 647 647 647 647 647 647 647 647 647 647 269 269 647 647 647 560 1016 761 662 740 723 608 587 751 747 281 585 720 566 932 763 771 649 777 657 655 668 733 761 1059 739 731 665 391 341 391 487 477 366 581 631 589 631 596 358 632 623 272 272 580 272 913 623 614 631 631 415 561 356 623 600 850 581 602 573 391 372 391 647 554 311 311 540 532 500 1000 1002 334 647';

const table = (widths: string) => widths.split(' ').map(Number);
const WIDTHS = { regular: table(REGULAR), bold: table(BOLD) };
const UNKNOWN = 1000;

/** The width of a run of text, in ems of the type size. */
export function textEms(text: string, bold = false): number {
  const widths = bold ? WIDTHS.bold : WIDTHS.regular;
  let total = 0;
  for (const char of text) {
    const plain = char.normalize('NFD').replace(/\p{M}/gu, '') || char;
    const code = plain.codePointAt(0)!;
    const extra = EXTRA.indexOf(char);
    const at = code >= 32 && code <= 126 ? code - 32 : extra >= 0 ? 95 + extra : -1;
    total += at >= 0 ? widths[at]! : UNKNOWN;
  }
  return total / 1000;
}

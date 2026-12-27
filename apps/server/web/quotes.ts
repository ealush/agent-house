// What a message box draws over its text, chips and quotes, and all that quotes need: one part that loads
// after the first screen (quotesLater.ts).
export { fromText, toDraft } from './message.ts';
export { asCards, forgetQuotes, full, mend, shown, spots, withFiles } from './quotesInBox.ts';
export { answer, answerIn } from './answerInBox.ts';
export { changing } from './boxEdit.ts';
export { editQuote, forgetCopied, keepQuotes, pasteQuotes, quoteAtCaret } from './quoteField.ts';
export { QuoteCard } from './QuoteCard.tsx';
export { MentionLayer } from './MentionLayer.tsx';

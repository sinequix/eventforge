export interface DocumentHead {
  title: string;
  description: string;
  canonical: string;
}

export function applyDocumentHead(html: string, head: DocumentHead): string;

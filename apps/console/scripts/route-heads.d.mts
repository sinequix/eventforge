export interface DocumentHead {
  title: string;
  description: string;
  canonical: string;
}

export function applyPrerenderedBody(html: string, route: string, body: string): string;
export function applyDocumentHead(html: string, head: DocumentHead): string;

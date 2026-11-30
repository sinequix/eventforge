import { renderToString } from "react-dom/server";
import AiInfoPage from "./AiInfoPage";

export { applyAiInfoDocument } from "./ai-info-document";

export function renderAiInfoHtml(): string {
  return renderToString(<AiInfoPage />);
}

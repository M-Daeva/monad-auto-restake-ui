// Page.tsx — path-based page switch. There is no router: the server's SPA
// fallback serves index.html for every path, so the page is picked from
// window.location here. /fund is the unlisted keeper-funding page.
import App from "./App";
import { FundPage } from "./components/FundPage";

export function Page() {
  if (window.location.pathname === "/fund") return <FundPage />;
  return <App />;
}

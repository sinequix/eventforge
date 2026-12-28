import { createContext, useContext } from "react";
import { api, type ApiClient } from "./api";

/** The control plane the console talks to: the local one unless a provider says otherwise. */
export const ApiContext = createContext<ApiClient>(api);

export const useApi = () => useContext(ApiContext);

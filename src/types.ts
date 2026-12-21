/** A confirmed transaction shown in the history list. */
export interface TxRecord {
  hash: string;
  label: string;
  timestamp: number;
}

export type OnTx = (hash: string, label: string) => void;

#!/usr/bin/env node
import {
  main
} from "./chunk-WKFSYVNL.mjs";
import "./chunk-K4E4YVKH.mjs";
import "./chunk-S2JG6LUM.mjs";

// src/bin.ts
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    console.error(`lurecheck: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
);

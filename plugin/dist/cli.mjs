#!/usr/bin/env node
import {
  main
} from "./chunk-TPNR2W3E.mjs";
import "./chunk-W4OC4WKG.mjs";
import "./chunk-WH25WVOI.mjs";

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

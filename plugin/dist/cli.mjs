#!/usr/bin/env node
import {
  main
} from "./chunk-RVRRE2S4.mjs";
import "./chunk-LSAI3L44.mjs";
import "./chunk-3FHKRLJP.mjs";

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

#!/usr/bin/env node
import {
  main
} from "./chunk-BRN53S7Z.mjs";
import "./chunk-PRJDLR52.mjs";
import "./chunk-EEGCGYBC.mjs";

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

#!/usr/bin/env node
import {
  main
} from "./chunk-RFE66CLN.mjs";
import "./chunk-KC54Q46T.mjs";
import "./chunk-OR3LGLQQ.mjs";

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

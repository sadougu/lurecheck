#!/usr/bin/env node
import {
  main
} from "./chunk-KYZIFW2U.mjs";
import "./chunk-EENLM7BI.mjs";
import "./chunk-V5RHTZ6P.mjs";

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

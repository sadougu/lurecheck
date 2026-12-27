#!/usr/bin/env node
import {
  main
} from "./chunk-IXCD5DV2.mjs";
import "./chunk-Q6LLXVNL.mjs";
import "./chunk-HZDLVB6D.mjs";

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

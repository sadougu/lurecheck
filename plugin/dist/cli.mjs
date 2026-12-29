#!/usr/bin/env node
import {
  main
} from "./chunk-IHHTCN36.mjs";
import "./chunk-XE2ULDPK.mjs";
import "./chunk-LQL5JXKL.mjs";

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

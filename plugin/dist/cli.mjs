#!/usr/bin/env node
import {
  main
} from "./chunk-SSWVF5FL.mjs";
import "./chunk-TZQB77KX.mjs";
import "./chunk-KE5ZGHLB.mjs";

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

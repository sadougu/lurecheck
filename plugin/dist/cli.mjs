#!/usr/bin/env node
import {
  main
} from "./chunk-2S3Y5UGF.mjs";
import "./chunk-2DICGN5L.mjs";
import "./chunk-XZR4DB5U.mjs";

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

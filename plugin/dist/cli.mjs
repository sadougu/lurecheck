#!/usr/bin/env node
import {
  main
} from "./chunk-TTLRAXQ6.mjs";
import "./chunk-OBWWKYHQ.mjs";
import "./chunk-46BIORZD.mjs";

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

#!/usr/bin/env node
import {
  main
} from "./chunk-5E3YWRRZ.mjs";
import "./chunk-BD3H3YM4.mjs";
import "./chunk-3QFKEFKS.mjs";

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

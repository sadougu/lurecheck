#!/usr/bin/env node
import {
  main
} from "./chunk-ELKASANQ.mjs";
import "./chunk-356YO4F6.mjs";
import "./chunk-EXUWPWDI.mjs";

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

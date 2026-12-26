#!/usr/bin/env node
import { createRequire as __lcCreateRequire } from 'node:module'; const require = __lcCreateRequire(import.meta.url);
import {
  main
} from "./chunk-OJ74MNWD.mjs";
import "./chunk-54PUNEDF.mjs";
import "./chunk-V767H35E.mjs";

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

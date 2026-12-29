#!/usr/bin/env node
import {
  main
} from "./chunk-VDWQEZH2.mjs";
import "./chunk-MGPDLH6B.mjs";
import "./chunk-PCLQ4SNO.mjs";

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

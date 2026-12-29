#!/usr/bin/env node
import {
  main
} from "./chunk-X3RCTROA.mjs";
import "./chunk-AG67A2EM.mjs";
import "./chunk-LPDNXGAL.mjs";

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

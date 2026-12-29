#!/usr/bin/env node
import {
  main
} from "./chunk-NMV24KVR.mjs";
import "./chunk-DN2UTKCT.mjs";
import "./chunk-3A46UMCL.mjs";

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

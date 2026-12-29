#!/usr/bin/env node
import {
  main
} from "./chunk-EKF4R662.mjs";
import "./chunk-V6QP2CKY.mjs";
import "./chunk-OEU5EWXR.mjs";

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

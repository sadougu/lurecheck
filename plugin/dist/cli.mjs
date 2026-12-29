#!/usr/bin/env node
import {
  main
} from "./chunk-MFB7V2QG.mjs";
import "./chunk-7GWOEASY.mjs";
import "./chunk-7BGU6V4I.mjs";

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

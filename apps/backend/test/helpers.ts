import 'reflect-metadata';
import { connectTestDatabase } from '@herald/shared/testing';

export const { pool, db, clearDatabase } = connectTestDatabase();

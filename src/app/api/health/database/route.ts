import { NextResponse } from 'next/server';
import connectToDatabase, { classifyMongoError } from '@/lib/mongodb';
import mongoose from 'mongoose';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    if (!process.env.MONGODB_URI) {
      console.error('Database health-check failed: MONGODB_URI environment variable is not defined.');
      return NextResponse.json(
        {
          success: false,
          database: 'disconnected',
          message: 'Database service unavailable',
        },
        { status: 503 }
      );
    }

    // Attempt database connection
    await connectToDatabase();

    const db = mongoose.connection.db;
    if (!db) {
      console.error('Database health-check failed: Database instance not initialized.');
      return NextResponse.json(
        {
          success: false,
          database: 'disconnected',
          message: 'Database service unavailable',
        },
        { status: 503 }
      );
    }

    // Execute real database ping
    const pingResult = await db.command({ ping: 1 });
    if (pingResult.ok !== 1) {
      console.error('Database health-check failed: MongoDB ping command did not return success status.');
      return NextResponse.json(
        {
          success: false,
          database: 'disconnected',
          message: 'Database service unavailable',
        },
        { status: 503 }
      );
    }

    console.log('✓ Database health check passed: ping successful');

    return NextResponse.json(
      {
        success: true,
        database: 'connected',
        message: 'Database connection healthy',
      },
      { status: 200 }
    );
  } catch (err: unknown) {
    const classified = classifyMongoError(err);
    console.error(`Database health-check failed [${classified.category}]: ${classified.diagnostic}`);

    return NextResponse.json(
      {
        success: false,
        database: 'disconnected',
        message: 'Database service unavailable',
      },
      { status: 503 }
    );
  }
}

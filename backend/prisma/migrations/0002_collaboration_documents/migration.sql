CREATE TABLE "collaboration_documents" (
    "room_id" TEXT NOT NULL,
    "state_base64" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "collaboration_documents_pkey" PRIMARY KEY ("room_id")
);

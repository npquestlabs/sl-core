-- CreateEnum
CREATE TYPE "LeaseDocumentKind" AS ENUM ('SIGNED_AGREEMENT', 'ID_DOCUMENT', 'INVENTORY', 'OTHER');

-- CreateTable
CREATE TABLE "lease_documents" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "lease_id" UUID NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "kind" "LeaseDocumentKind" NOT NULL,
    "title" VARCHAR(255),
    "file_name" VARCHAR(255) NOT NULL,
    "content_type" VARCHAR(100) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "storage_key" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "lease_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "lease_documents_storage_key_key" ON "lease_documents"("storage_key");

-- CreateIndex
CREATE INDEX "lease_documents_lease_id_idx" ON "lease_documents"("lease_id");

-- AddForeignKey
ALTER TABLE "lease_documents" ADD CONSTRAINT "lease_documents_lease_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "leases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lease_documents" ADD CONSTRAINT "lease_documents_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

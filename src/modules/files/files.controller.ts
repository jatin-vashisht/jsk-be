import { Body, Controller, Delete, Get, HttpStatus, Inject, Param, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth } from '../../common/auth/decorators';
import { FieldErrors } from '../../common/errors';
import { requestMeta } from '../../common/request-meta';
import { UPLOAD_PURPOSES, type Purpose } from './files-rules';
import { ContentQueryDto, DeletedDto, DocumentsDto, FileIdDto, FileViewDto, OwnerQueryDto, UploadDto } from './files.dto';
import { FilesService } from './files.service';

/** The largest upload accepted at all (loan documents, 5 MB); each purpose has its own smaller limit. */
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
type Uploaded = { buffer: Buffer; originalname: string; size: number };

/**
 * Files (PRD §8, decision DEC-11): upload through the API (type, size and the file's first bytes are
 * checked before anything is stored), view / download through the API (permission checked; identity
 * documents audited on every view). Who may upload or view depends on whose file it is.
 */
@ApiTags('Files')
@ApiCookieAuth()
@Controller('files')
export class FilesController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES + 1, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'purpose'],
      properties: { file: { type: 'string', format: 'binary' }, purpose: { type: 'string', enum: UPLOAD_PURPOSES }, owner: { type: 'string', description: 'JSV-M-1249 · LN-2026-0149 · STF-004 · me' } },
    },
  })
  @ApiOperation({ summary: 'Upload a document (multipart). With an owner it becomes that record’s current file; without one it waits for its form to be saved' })
  @ApiCreatedResponse({ type: FileViewDto })
  upload(@UploadedFile() file: Uploaded | undefined, @Body() body: UploadDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    if (!file) throw new FieldErrors({ file: 'Choose a file to upload' });
    return this.files.upload({ buffer: file.buffer, originalName: file.originalname, size: file.size }, body.purpose as Purpose, body.owner, auth, requestMeta(req, auth.sessionId));
  }

  @Get()
  @ApiOperation({ summary: 'A member’s, loan’s or staff member’s documents: every kind they can have, with the current files' })
  @ApiOkResponse({ type: DocumentsDto })
  list(@Query() q: OwnerQueryDto, @CurrentAuth() auth: AuthContext) {
    return this.files.list(q.owner, auth);
  }

  @Get(':id')
  @ApiOperation({ summary: 'About one file' })
  @ApiOkResponse({ type: FileViewDto })
  info(@Param() p: FileIdDto, @CurrentAuth() auth: AuthContext) {
    return this.files.info(p.id, auth);
  }

  @Get(':id/content')
  @ApiProduces('application/pdf', 'image/jpeg', 'image/png', 'text/csv')
  @ApiOperation({ summary: 'The file itself (opens in the browser; ?download=1 saves it). Views of Aadhaar / PAN copies are audited' })
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' }, description: 'The file' })
  async content(@Param() p: FileIdDto, @Query() q: ContentQueryDto, @CurrentAuth() auth: AuthContext, @Req() req: Request, @Res() res: Response) {
    const f = await this.files.content(p.id, auth, requestMeta(req, auth.sessionId), q.download === '1' || q.download === 'true');
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Length', String(f.body.length));
    res.setHeader('Content-Disposition', `${f.download ? 'attachment' : 'inline'}; filename="${f.name.replace(/"/g, '')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(HttpStatus.OK).end(f.body);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Remove a document (kept in the history; an unsaved upload is deleted for good)' })
  @ApiOkResponse({ type: DeletedDto })
  remove(@Param() p: FileIdDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.files.remove(p.id, auth, requestMeta(req, auth.sessionId));
  }
}


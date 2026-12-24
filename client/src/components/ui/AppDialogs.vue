<script setup lang="ts">
import { closeDialog, openDialogs } from '../../ui/dialogs'
</script>

<template>
  <component :is="dialog.component" v-for="dialog in openDialogs" :key="dialog.id" v-bind="dialog.props" @close="closeDialog(dialog.id)" />
</template>
